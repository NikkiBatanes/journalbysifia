/** @jest-environment node */
import {webcrypto} from 'node:crypto';
import {recoverSandboxBilling, runScheduledSandboxRecovery} from '../../../supabase/functions/_shared/journalCloudSandboxBillingRecovery';

const config = {url: 'https://db.invalid', anonKey: 'public-test', projectId: 'project', revenueCatKey: 'rc-test'};
const bearer = 'Bearer header.' + btoa(JSON.stringify({role: 'service_role'})) + '.test';
const request = (authorization = bearer) => new Request('https://edge.invalid', {
  method: 'POST', headers: {authorization},
});
const source = (id: string, active: boolean | null) => ({
  owner_id: id, sandbox_active: active, sandbox_expires_at: null,
});
const plan = {environment: 'sandbox', entitlements: {items: [{lookup_key: 'journal_cloud'}]}, gives_access: true};

function fixture(active: boolean | null, item: unknown, dbHeaders: Record<string, string> = {Authorization: bearer, apikey: 'public-test'}) {
  const writes: Record<string, unknown>[] = [];
  const send = jest.fn(async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith('/journal_cloud_sandbox_recovery_accounts')) {
      expect(init.headers).toEqual({...dbHeaders, 'Content-Type': 'application/json'});
      return new Response(JSON.stringify([source('qa-a', active), source('qa-b', false)]));
    }
    if (url.hostname === 'api.revenuecat.com') {
      expect(url.searchParams.get('environment')).toBe('sandbox');
      const items = url.pathname.includes('/qa-a/') && item !== undefined ? [item] : [];
      return new Response(JSON.stringify({items}));
    }
    expect(url.pathname).toBe('/rest/v1/rpc/reconcile_journal_cloud_entitlement');
    writes.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({status: 'reconciled'}));
  });
  return {send: send as unknown as typeof fetch, writes};
}

beforeAll(() => {
  if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', {value: webcrypto, configurable: true});
});

it.each([[false, true], [null, true], [true, false]])('repairs stored access %s from verified access %s', async (stored, current) => {
  const {send, writes} = fixture(stored, {...plan, gives_access: current});
  const res = await recoverSandboxBilling(request(), config, send);
  expect(await res.json()).toMatchObject({matched: 1, reconciled: 1, failed: 0});
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({p_environment: 'SANDBOX', p_owner_user_id: 'qa-a',
    p_event_type: 'SANDBOX_STATE_CHECK', p_authoritative_active: current, p_product_id: null});
});
it('skips two matching sources', async () => {
  const {send, writes} = fixture(true, plan);
  expect(await (await recoverSandboxBilling(request(), config, send)).json()).toMatchObject({matched: 2});
  expect(writes).toEqual([]);
});
it.each([{}, {...plan, gives_access: null}, {...plan, entitlements: {items: [], next_page: '/more'}}])(
  'preserves access on incomplete provider data', async item => {
    const {send, writes} = fixture(true, item);
    const res = await recoverSandboxBilling(request(), config, send);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({matched: 1, failed: 1});
    expect(writes).toEqual([]);
  });
it('denies an ordinary caller before any external request', async () => {
  const {send} = fixture(false, plan);
  expect((await recoverSandboxBilling(request('Bearer user-test'), config, send)).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
});

it('requires PostgREST to verify the token before reading RevenueCat', async () => {
  const send = jest.fn(async () => new Response(null, {status: 401}));
  const result = await recoverSandboxBilling(request(), config, send);
  expect(result.status).toBe(503);
  expect(send).toHaveBeenCalledTimes(1);
});

it('repairs a missed renewal even when access is still active', async () => {
  const end = 1_900_000_000_000;
  const {send, writes} = fixture(true, {...plan, current_period_ends_at: end});
  expect((await recoverSandboxBilling(request(), config, send)).status).toBe(200);
  expect(writes[0]).toMatchObject({p_authoritative_active: true,
    p_authoritative_expires_at: new Date(end).toISOString()});
});

describe('sandbox scheduler', () => {
  const dispatch = '1c9a09e6-a131-444f-962f-5e0793c45bca';
  const key = bearer.slice('Bearer '.length);
  const wake = () => new Request('https://edge.invalid', {
    method: 'POST', headers: {'x-journal-dispatch-id': dispatch},
  });
  it('accepts only previously queued work and records aggregate results once', async () => {
    const {send: recover} = fixture(true, plan, {Authorization: bearer, apikey: key});
    let available = true;
    let completions = 0;
    const send: typeof fetch = async (url, init) => {
      const path = String(url);
      if (path.endsWith('/journal_cloud_claim_sandbox_billing_run')) {
        expect(init?.headers).toMatchObject({Authorization: bearer});
        expect(JSON.parse(String(init?.body))).toEqual({p_dispatch_id: dispatch});
        const claimed = available;
        available = false;
        return new Response(JSON.stringify(claimed));
      }
      if (path.endsWith('/journal_cloud_finish_sandbox_billing_run')) {
        expect(JSON.parse(String(init?.body))).toEqual({p_dispatch_id: dispatch,
          p_http_status: 200, p_matched: 2, p_reconciled: 0, p_failed: 0});
        completions++;
        return new Response('true');
      }
      return recover(url, init);
    };
    const replies = await Promise.all([1, 2].map(() => runScheduledSandboxRecovery(wake(), config, key, send)));
    expect(replies.map(r => r.status).sort()).toEqual([200, 202]);
    expect(completions).toBe(1);
  });
  it('uses the hosted secret only as an API key throughout a scheduled check', async () => {
    const secret = 'sb_secret_test';
    const {send: recover} = fixture(true, plan, {apikey: secret});
    const send: typeof fetch = async (url, init) => {
      if (String(url).includes('/rest/v1/rpc/')) {
        expect(init?.headers).toEqual({apikey: secret, 'Content-Type': 'application/json'});
        if (String(url).includes('_sandbox_billing_run')) return new Response('true');
      }
      return recover(url, init);
    };
    expect((await runScheduledSandboxRecovery(wake(), {...config, anonKey: ''}, secret, send)).status).toBe(200);
  });
  it('ignores unsolicited work before looking up subscribers', async () => {
    const send = jest.fn(async () => new Response('false'));
    const response = await runScheduledSandboxRecovery(wake(), config, key, send);
    expect(response.status).toBe(202);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('fails closed when a claim cannot be verified', async () => {
    const send = jest.fn(async () => new Response(null, {status: 503}));
    expect((await runScheduledSandboxRecovery(wake(), config, key, send)).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('rejects the old bearer-only format before any RPC', async () => {
    const send = jest.fn();
    expect((await runScheduledSandboxRecovery(request('Bearer ' + 'a1'.repeat(32)), config, key, send)).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
  it('reports a failed account lookup in the private completion record', async () => {
    const send = jest.fn().mockResolvedValueOnce(new Response('true'))
      .mockResolvedValueOnce(new Response(null, {status: 503})).mockResolvedValueOnce(new Response('true'));
    expect((await runScheduledSandboxRecovery(wake(), config, key, send)).status).toBe(503);
    expect(JSON.parse(send.mock.calls[2][1].body)).toMatchObject({p_http_status: 503, p_matched: null});
  });
  it('cannot report success if storage of the result fails', async () => {
    const {send: recover} = fixture(true, plan, {Authorization: bearer, apikey: key});
    const send: typeof fetch = (url, init) => {
      if (String(url).endsWith('/journal_cloud_claim_sandbox_billing_run')) return Promise.resolve(new Response('true'));
      if (String(url).endsWith('/journal_cloud_finish_sandbox_billing_run')) return Promise.resolve(new Response('false'));
      return recover(url, init);
    };
    expect((await runScheduledSandboxRecovery(wake(), config, key, send)).status).toBe(503);
  });
});
