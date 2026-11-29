import {fetchJournalCloudSubscriptionState} from './revenueCatSubscriptionState.ts';
import {sha256Hex} from './revenueCatJournalCloud.ts';

interface Config {
  url: string;
  anonKey: string;
  projectId: string;
  revenueCatKey: string;
}

interface PracticeAccount {
  owner_id: string;
  sandbox_active: boolean | null;
  sandbox_expires_at: string | null;
}

const reply = (status: number, result: object) => new Response(JSON.stringify(result), {
  status, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
});

export async function recoverSandboxBilling(request: Request, config: Config, send: typeof fetch = fetch) {
  if (request.method !== 'POST') return reply(405, {error: 'POST required'});
  const authorization = request.headers.get('authorization') ?? '';
  if (!config.anonKey || !config.url || !config.projectId || !config.revenueCatKey) {
    return reply(503, {error: 'Server configuration incomplete'});
  }
  // This filter only rejects ordinary callers early. PostgREST independently
  // verifies the caller's JWT and its EXECUTE grant on each server-only RPC.
  let serviceRoleClaim = false;
  try {
    const token = /^Bearer ([^. ]+\.[^. ]+\.[^. ]+)$/.exec(authorization)?.[1];
    if (token) {
      const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      serviceRoleClaim = JSON.parse(atob(payload)).role === 'service_role';
    }
  } catch { /* Malformed tokens have no service role. */ }
  if (!serviceRoleClaim) {
    return reply(401, {error: 'Server authorization required'});
  }

  return recoverSandboxAccounts(config, sandboxRpc(config.url, {apikey: config.anonKey, Authorization: authorization}, send), send);
}

async function recoverSandboxAccounts(config: Config, rpc: ReturnType<typeof sandboxRpc>, send: typeof fetch) {
  if (!config.projectId || !config.revenueCatKey) return reply(503, {error: 'Server configuration incomplete'});
  let accounts: PracticeAccount[];
  try {
    accounts = await rpc('journal_cloud_sandbox_recovery_accounts', {});
    if (!Array.isArray(accounts) || accounts.length !== 2 || new Set(accounts.map(a => a.owner_id)).size !== 2) {
      return reply(409, {error: 'Expected both eligible test accounts'});
    }
  } catch {
    return reply(503, {error: 'Test accounts unavailable'});
  }

  let matched = 0;
  let reconciled = 0;
  let failed = 0;
  for (const account of accounts) {
    try {
      const started = new Date().toISOString();
      const state = await fetchJournalCloudSubscriptionState({
        projectId: config.projectId, customerId: account.owner_id,
        apiKey: config.revenueCatKey, environment: 'SANDBOX', fetchImpl: send,
      });
      const storedEnd = account.sandbox_expires_at === null ? null : Date.parse(account.sandbox_expires_at);
      // An inactive source can retain verified ordinary-expiry evidence from a
      // signed store event. An independent lookup cannot re-establish its reason.
      if (state.active === account.sandbox_active && (!state.active || storedEnd === state.expiresAtMs)) {
        matched++;
        continue;
      }
      const observation = {
        owner: account.owner_id, environment: 'SANDBOX', started,
        active: state.active, expiresAtMs: state.expiresAtMs,
      };
      const result = await rpc('reconcile_journal_cloud_entitlement', {
        p_event_id: 'sandbox-recovery-' + crypto.randomUUID(),
        p_payload_sha256: await sha256Hex(JSON.stringify(observation)),
        p_event_type: 'SANDBOX_STATE_CHECK', p_disposition: 'reconcile',
        p_reason: 'independent_provider_lookup', p_environment: 'SANDBOX',
        p_owner_user_id: account.owner_id, p_external_customer_id: account.owner_id,
        p_product_id: null, p_event_occurred_at: null, p_authoritative_active: state.active,
        p_authoritative_expires_at: state.expiresAtMs === null ? null : new Date(state.expiresAtMs).toISOString(),
        p_reconciled_at: started,
      });
      if (result?.status !== 'reconciled') throw new Error('Reconciliation not accepted');
      reconciled++;
    } catch {
      failed++;
    }
  }
  return reply(failed ? 503 : 200, {environment: 'SANDBOX', matched, reconciled, failed});
}

function sandboxRpc(baseUrl: string, headers: Record<string, string>, send: typeof fetch) {
  return async (name: string, args: object) => {
    const response = await send(new URL('/rest/v1/rpc/' + name, baseUrl), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: {...headers, 'Content-Type': 'application/json'},
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error('Database response ' + response.status);
    return response.json();
  };
}

// A public dispatch ID can wake only work already authorized by the database.
// The atomic claim prevents two deliveries from processing the same job.
export async function runScheduledSandboxRecovery(
  request: Request,
  config: Config,
  serviceRoleKey: string,
  send: typeof fetch = fetch,
) {
  if (request.method !== 'POST') return reply(405, {error: 'POST required'});
  const dispatch = request.headers.get('x-journal-dispatch-id') ?? '';
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(dispatch)) {
    return reply(400, {error: 'Invalid dispatch ID'});
  }
  if (!config.url || !serviceRoleKey) return reply(503, {error: 'Scheduler unavailable'});

  const headers: Record<string, string> = {apikey: serviceRoleKey};
  if (!serviceRoleKey.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + serviceRoleKey;
  const rpc = sandboxRpc(config.url, headers, send);
  let claimed: unknown;
  try {
    claimed = await rpc('journal_cloud_claim_sandbox_billing_run', {p_dispatch_id: dispatch});
  } catch (error) {
    // Never expose database response bodies, credentials or dispatch identifiers.
    const match = error instanceof Error && /^Database response ([45][0-9]{2})$/.exec(error.message);
    return reply(503, {error: 'Scheduled check unavailable', stage: 'claim', database_status: match ? Number(match[1]) : null});
  }
  try {
    if (claimed === false) return reply(202, {accepted: false});
    if (claimed !== true) return reply(503, {error: 'Claim unavailable'});
    const response = await recoverSandboxAccounts(config, rpc, send);
    const {matched, reconciled, failed} = await response.json();
    const saved = await rpc('journal_cloud_finish_sandbox_billing_run', {
      p_dispatch_id: dispatch, p_http_status: response.status,
      p_matched: matched ?? null, p_reconciled: reconciled ?? null, p_failed: failed ?? null,
    });
    if (saved !== true) return reply(503, {error: 'Result unavailable'});
    return reply(response.status, {accepted: true});
  } catch {
    return reply(503, {error: 'Scheduled check unavailable'});
  }
}
