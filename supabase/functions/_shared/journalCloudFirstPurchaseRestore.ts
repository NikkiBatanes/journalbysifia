import {sha256Hex} from './revenueCatJournalCloud.ts';
import {fetchJournalCloudSubscriptionState} from './revenueCatSubscriptionState.ts';

interface Config {
  url: string;
  anonKey: string;
  serviceKey: string;
  projectId: string;
  revenueCatKey: string;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const reply = (code: number, status: string) => new Response(JSON.stringify({status}), {
  status: code, headers: {'Cache-Control': 'no-store', 'Content-Type': 'application/json'},
});

export async function restoreFirstPurchase(request: Request, config: Config, send = fetch) {
  if (request.method !== 'POST') return reply(405, 'post_required');
  const authorization = request.headers.get('Authorization');
  if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) return reply(401, 'sign_in_required');
  if (!config.url || !config.anonKey || !config.serviceKey || !config.projectId || !config.revenueCatKey) {
    return reply(503, 'verification_unavailable');
  }

  // The operation takes no client arguments. Only Supabase Auth identifies the owner.
  try {
    const verified = await send(new URL('/auth/v1/user', config.url), {
      headers: {apikey: config.anonKey, Authorization: authorization},
      signal: AbortSignal.timeout(8000), redirect: 'error',
    });
    if ([401, 403].includes(verified.status)) return reply(401, 'sign_in_required');
    if (!verified.ok) return reply(503, 'verification_unavailable');
    const user = await verified.json();
    if (typeof user?.id !== 'string' || !uuid.test(user.id) || user.is_anonymous === true || !user.email_confirmed_at) {
      return reply(403, 'verified_account_required');
    }
    const owner: string = user.id;
    const headers: Record<string, string> = {apikey: config.serviceKey, 'Content-Type': 'application/json'};
    if (!config.serviceKey.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + config.serviceKey;
    async function rpc(name: string, args: object) {
      const result = await send(new URL('/rest/v1/rpc/' + name, config.url), {
        method: 'POST', headers, body: JSON.stringify(args), redirect: 'error', signal: AbortSignal.timeout(8000),
      });
      if (!result.ok) throw new Error('Restore lookup unavailable');
      return result.json();
    }
    const claim = await rpc('journal_cloud_begin_first_purchase_check', {p_owner: owner});
    if (claim?.status === 'existing_records' || claim?.status === 'retry_later') return reply(200, claim.status);
    if (claim?.status !== 'check_provider' || typeof claim.ticket !== 'string' || !uuid.test(claim.ticket)) {
      return reply(503, 'verification_unavailable');
    }
    const state = await fetchJournalCloudSubscriptionState({
      customerId: owner, environment: 'PRODUCTION', requireOriginalStoreOwner: true,
      projectId: config.projectId, apiKey: config.revenueCatKey, fetchImpl: send,
    });
    if (!state.active) return reply(200, 'no_active_subscription');
    if (!state.expiresAtMs || state.expiresAtMs <= Date.now()) return reply(503, 'verification_unavailable');
    const expiry = new Date(state.expiresAtMs).toISOString();
    const evidence = await sha256Hex(JSON.stringify([config.projectId, owner, 'PRODUCTION', 'journal_cloud', expiry, claim.ticket]));
    const result = await rpc('journal_cloud_finish_first_purchase_check', {
      p_owner: owner, p_ticket: claim.ticket, p_expires_at: expiry, p_evidence_sha256: evidence,
    });
    if (result === 'recovered' || result === 'existing_records' || result === 'retry_later') return reply(200, result);
  } catch {
    // Auth, RevenueCat and database errors must never be treated as a negative purchase decision.
  }
  return reply(503, 'verification_unavailable');
}
