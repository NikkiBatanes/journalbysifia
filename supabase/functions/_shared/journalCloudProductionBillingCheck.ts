import {fetchJournalCloudSubscriptionState} from './revenueCatSubscriptionState.ts';

interface Config {
  url: string;
  anonKey: string;
  projectId: string;
  revenueCatKey: string;
}

interface Candidate {
  owner_id: string;
  source_active: boolean;
  source_expires_at: string | null;
  grant_active: boolean | null;
  grant_expires_at: string | null;
  source_event_id?: string;
  grant_current?: boolean;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const pageSize = 25;
const millis = (value: string | null) => value === null ? null : Date.parse(value);
const validTime = (v: unknown) => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
const reply = (status: number, body: object) => new Response(JSON.stringify(body), {
  status, headers: {'Cache-Control': 'no-store', 'Content-Type': 'application/json'},
});

function validPage(value: unknown, cursor: string | null, repair: boolean): value is Candidate[] {
  if (!Array.isArray(value) || value.length > pageSize) return false;
  let previous = cursor ?? '';
  for (const row of value) {
    if (!row || typeof row.owner_id !== 'string' || !uuid.test(row.owner_id) || row.owner_id <= previous ||
        typeof row.source_active !== 'boolean' ||
        (row.grant_active !== null && typeof row.grant_active !== 'boolean') ||
        !validTime(row.source_expires_at) || !validTime(row.grant_expires_at)) return false;
    if (repair && (typeof row.source_event_id !== 'string' || !row.source_event_id.trim() ||
        typeof row.grant_current !== 'boolean')) return false;
    previous = row.owner_id;
  }
  return true;
}

export async function checkProductionBilling(request: Request, config: Config, send: typeof fetch = fetch) {
  if (request.method !== 'POST') return reply(405, {error: 'POST required'});
  const authorization = request.headers.get('authorization');
  if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) return reply(401, {error: 'Server authorization required'});
  const params = new URL(request.url).searchParams;
  const mode = params.get('mode') ?? 'read_only';
  if (mode !== 'read_only' && mode !== 'repair_verified_grants') return reply(400, {error: 'Invalid mode'});
  const cursor = params.get('after');
  if (cursor !== null && !uuid.test(cursor)) return reply(400, {error: 'Invalid page cursor'});
  if (!config.url || !config.anonKey || !config.projectId || !config.revenueCatKey) {
    return reply(503, {error: 'Billing check configuration incomplete'});
  }

  return compareProductionPage(config, cursor, {apikey: config.anonKey, Authorization: authorization}, send, mode === 'repair_verified_grants');
}

async function compareProductionPage(config: Config, cursor: string | null, headers: Record<string, string>, send: typeof fetch, repair = false) {
  let rows: unknown;
  try {
    const lookupName = repair ? 'journal_cloud_verified_grant_repair_candidates' : 'journal_cloud_production_billing_candidates';
    const lookup = await send(new URL('/rest/v1/rpc/' + lookupName, config.url), {
      method: 'POST', headers: {...headers, 'Content-Type': 'application/json'},
      body: JSON.stringify({p_after_owner: cursor}), redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (lookup.status === 401 || lookup.status === 403) return reply(lookup.status, {error: 'Server authorization required'});
    if (!lookup.ok) return reply(503, {error: 'Billing lookup unavailable'});
    rows = await lookup.json();
  } catch {
    return reply(503, {error: 'Billing lookup unavailable'});
  }
  if (!validPage(rows, cursor, repair)) return reply(503, {error: 'Invalid billing lookup result'});

  const counts = {matched: 0, mismatched: 0, repaired: 0, failed: 0};
  for (let offset = 0; offset < rows.length; offset += 5) {
    const results = await Promise.all(rows.slice(offset, offset + 5).map(async row => {
      try {
        const current = await fetchJournalCloudSubscriptionState({
          projectId: config.projectId, customerId: row.owner_id, apiKey: config.revenueCatKey,
          environment: 'PRODUCTION', fetchImpl: send,
        });
        const sourceEnd = millis(row.source_expires_at);
        // Inactive sources may retain the last verified paid-through date for recovery.
        const sourceMatches = row.source_active === current.active && (!current.active || sourceEnd === current.expiresAtMs);
        const grantMatches = row.grant_active === row.source_active && millis(row.grant_expires_at) === sourceEnd;
        if (!sourceMatches) return 'mismatched';
        if (!repair) return grantMatches ? 'matched' : 'mismatched';
        if (grantMatches && row.grant_current) return 'matched';

        const response = await send(new URL('/rest/v1/rpc/journal_cloud_restore_verified_grant', config.url), {
          method: 'POST', headers: {...headers, 'Content-Type': 'application/json'},
          body: JSON.stringify({p_owner: row.owner_id, p_expected_event: row.source_event_id}),
          redirect: 'error', signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return 'failed';
        const outcome: unknown = await response.json();
        if (outcome === 'matched' || outcome === 'repaired') return outcome;
        if (outcome === 'conflict' || outcome === 'source_unavailable') return 'mismatched';
        return 'failed';
      } catch {
        return 'failed';
      }
    }));
    for (const result of results) counts[result]++;
  }
  // A partial page must be retried with the same cursor.
  return reply(counts.failed ? 503 : 200, {
    environment: 'PRODUCTION', mode: repair ? 'repair_verified_grants' : 'read_only', checked: rows.length, ...counts,
    next_after: !counts.failed && rows.length === pageSize ? rows[pageSize - 1].owner_id : null,
  });
}

export async function runScheduledProductionCheck(
  request: Request, config: Config, key: string, send: typeof fetch = fetch,
) {
  if (request.method !== 'POST') return reply(405, {error: 'POST required'});
  const dispatch = request.headers.get('x-journal-dispatch-id') ?? '';
  if (!uuid.test(dispatch)) return reply(400, {error: 'Invalid dispatch'});
  if (!key || !config.url || !config.projectId || !config.revenueCatKey) return reply(503, {error: 'Scheduler unavailable'});
  const headers: Record<string, string> = {apikey: key, 'Content-Type': 'application/json'};
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  async function rpc(name: string, args: object) {
    const res = await send(new URL('/rest/v1/rpc/' + name, config.url), {
      method: 'POST', headers, body: JSON.stringify(args), redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error('Database request failed');
    return res.json();
  }
  try {
    const claim = await rpc('journal_cloud_claim_production_billing_check', {p_dispatch: dispatch});
    if (claim === null) return reply(202, {accepted: false});
    if (!claim || (claim.after !== null && (typeof claim.after !== 'string' || !uuid.test(claim.after)))) {
      throw new Error('Invalid claim');
    }
    // The database chooses the cursor. Public callers can only wake queued work.
    const page = await compareProductionPage(config, claim.after, headers, send);
    const result = await page.json();
    const saved = await rpc('journal_cloud_finish_production_billing_check', {
      p_dispatch: dispatch, p_ok: page.ok, p_matched: result.matched ?? 0,
      p_mismatched: result.mismatched ?? 0, p_after: page.ok ? result.next_after : null,
    });
    if (saved !== true) throw new Error('Completion unavailable');
    return reply(page.ok ? 200 : 503, {accepted: true});
  } catch {
    return reply(503, {error: 'Scheduled comparison unavailable'});
  }
}
