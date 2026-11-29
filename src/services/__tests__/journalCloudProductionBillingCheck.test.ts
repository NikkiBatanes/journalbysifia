/** @jest-environment node */
import {checkProductionBilling, runScheduledProductionCheck} from '../../../supabase/functions/_shared/journalCloudProductionBillingCheck';

const config = {url: 'https://db.invalid', anonKey: 'public', projectId: 'journal', revenueCatKey: 'provider-test'};
const id = (i: number) => '00000000-0000-0000-0000-' + String(i).padStart(12, '0');
const expiry = '2030-01-10T00:00:00Z';
const row = (i: number) => ({
  owner_id: id(i), source_active: true, grant_active: true, source_expires_at: expiry, grant_expires_at: expiry,
});
const active = {environment: 'production', entitlements: {items: [{lookup_key: 'journal_cloud'}]},
  gives_access: true, current_period_ends_at: Date.parse(expiry)};

const json = (body: unknown) => new Response(JSON.stringify(body));

function check(rows: unknown, provider: () => Response = () => json({items: [active]}), after?: string) {
  const send = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'db.invalid') {
      expect(url.pathname).toBe('/rest/v1/rpc/journal_cloud_production_billing_candidates');
      expect(init?.headers).toMatchObject({apikey: 'public', Authorization: 'Bearer incoming'});
      expect(JSON.parse(String(init?.body))).toEqual({p_after_owner: after ?? null});
      return rows instanceof Response ? rows : json(rows);
    }
    expect(url.hostname).toBe('api.revenuecat.com');
    expect(init?.method).toBe('GET');
    expect(url.searchParams.get('environment')).toBe('production');
    return provider();
  });
  const request = new Request('https://edge.invalid/check' + (after ? '?after=' + after : ''), {
    method: 'POST', headers: {Authorization: 'Bearer incoming'},
  });
  return {send, response: checkProductionBilling(request, config, send)};
}

it('accepts the verified empty page without contacting the store', async () => {
  const {response, send} = check([]);
  expect(await (await response).json()).toMatchObject({checked: 0, matched: 0, failed: 0, mismatched: 0, next_after: null});
  expect(send).toHaveBeenCalledTimes(1);
});

it('compares store access, projected access and both expiration dates without repairs', async () => {
  const {response, send} = check([row(1), {...row(2), grant_active: null},
    {...row(3), grant_expires_at: null}, {...row(4), source_active: false, grant_active: false},
    {...row(5), source_expires_at: null, grant_expires_at: null}]);
  expect(await (await response).json()).toMatchObject({matched: 1, mismatched: 4, failed: 0});
  expect(send).toHaveBeenCalledTimes(6);
});

it('retains historical paid-through evidence for an inactive subscriber', async () => {
  const result = check([{...row(1), source_active: false, grant_active: false}],
    () => json({items: [{...active, environment: 'sandbox'}]}));
  expect(await (await result.response).json()).toMatchObject({matched: 1, mismatched: 0});
});

it('resumes after the last owner on a full successful page', async () => {
  const rows = Array.from({length: 25}, (_, i) => row(i + 2));
  const result = check(rows, undefined, id(1));
  expect(await (await result.response).json()).toMatchObject({matched: 25, next_after: id(26)});
});

it('requires retrying a partial page when provider verification fails', async () => {
  let calls = 0;
  const {response} = check(Array.from({length: 25}, (_, i) => row(i + 1)),
    () => ++calls === 3 ? new Response(null, {status: 429}) : json({items: [active]}));
  const res = await response;
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({matched: 24, failed: 1, next_after: null});
});

it.each([401, 403, 503])('stops on database HTTP %i before a provider request', async status => {
  const {response, send} = check(new Response(null, {status}));
  expect((await response).status).toBe(status);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([[row(2), row(2)], [{...row(2), source_expires_at: 'bad-date'}], [row(1)]])(
  'rejects malformed or non-advancing data', async (...rows) => {
    const {response, send} = check(rows, undefined, id(1));
    expect((await response).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(1);
  });

it('requires a credential and a valid cursor before a lookup', async () => {
  const {response, send} = check([], undefined, 'invalid');
  expect((await response).status).toBe(400);
  expect((await checkProductionBilling(new Request('https://edge.invalid', {method: 'POST'}), config, send)).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
});

describe('scheduled production comparison', () => {
  const wake = () => new Request('https://edge.invalid?after=' + id(99), {
    method: 'POST', headers: {'x-journal-dispatch-id': id(10)},
  });
  it('declines an unclaimed dispatch before using the provider', async () => {
    const send = jest.fn(async () => json(null));
    const res = await runScheduledProductionCheck(wake(), config, 'sb_secret_test', send);
    expect(res.status).toBe(202);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])('records the aggregate result using only the cursor returned by the claim: %s', async ok => {
    const paths: string[] = [];
    const send: typeof fetch = async (input, init) => {
      const name = new URL(String(input)).pathname.split('/').pop()!;
      paths.push(name);
      expect(init?.headers).toMatchObject({apikey: 'sb_secret_test'});
      const args = JSON.parse(String(init?.body));
      if (name === 'journal_cloud_claim_production_billing_check') return json({after: id(4)});
      if (name === 'journal_cloud_production_billing_candidates') {
        expect(args).toEqual({p_after_owner: id(4)});
        return ok ? json([]) : new Response(null, {status: 503});
      }
      expect(name).toBe('journal_cloud_finish_production_billing_check');
      expect(args).toEqual({p_dispatch: id(10), p_ok: ok, p_matched: 0, p_mismatched: 0, p_after: null});
      return json(true);
    };
    const res = await runScheduledProductionCheck(wake(), config, 'sb_secret_test', send);
    expect(res.status).toBe(ok ? 200 : 503);
    expect(paths).toHaveLength(3);
  });
});

describe('on-demand production grant repair', () => {
  const missing = {...row(1), grant_active: null, grant_current: false, source_event_id: 'verified-event'};
  async function run(candidate: object, store: Response, outcome?: Response, mode = 'repair_verified_grants') {
    const calls: string[] = [];
    const send: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      if (url.hostname === 'api.revenuecat.com') return store;
      expect(init?.headers).toMatchObject({apikey: 'public', Authorization: 'Bearer incoming'});
      if (url.pathname.endsWith('/journal_cloud_verified_grant_repair_candidates')) return json([candidate]);
      expect(url.pathname).toBe('/rest/v1/rpc/journal_cloud_restore_verified_grant');
      expect(JSON.parse(String(init?.body))).toEqual({p_owner: id(1), p_expected_event: 'verified-event'});
      return outcome ?? new Response(null, {status: 500});
    };
    const response = await checkProductionBilling(new Request('https://edge.invalid/check?mode=' + mode, {
      method: 'POST', headers: {Authorization: 'Bearer incoming'},
    }), config, send);
    return {status: response.status, result: await response.json(), calls};
  }
  it.each([
    ['repaired', 'repaired'], ['matched', 'matched'], ['conflict', 'mismatched'],
    ['source_unavailable', 'mismatched'], ['unknown', 'failed'],
  ])('handles database outcome %s', async (outcome, count) => {
    const r = await run(missing, json({items: [active]}), json(outcome));
    expect(r.result[count]).toBe(1);
    expect(r.status).toBe(count === 'failed' ? 503 : 200);
    expect(r.calls).toHaveLength(3);
  });
  it('repairs an incorrect verification date even when access and expiry match', async () => {
    const r = await run({...missing, grant_active: true}, json({items: [active]}), json('repaired'));
    expect(r.result.repaired).toBe(1);
  });
  it('skips writes for existing matches, provider disagreements and provider failures', async () => {
    for (const [store, count] of [
      [json({items: [active]}), 'matched'], [json({items: []}), 'mismatched'],
      [new Response(null, {status: 429}), 'failed'],
    ] as const) {
      const r = await run({...missing, grant_active: true, grant_current: true}, store);
      expect(r.result[count]).toBe(1);
      expect(r.calls).toHaveLength(2);
    }
    const r = await run(missing, json({items: []}));
    expect(r.result.mismatched).toBe(1);
    expect(r.calls).toHaveLength(2);
  });
  it('requires an explicit supported mode and a valid event before reaching the store', async () => {
    expect(await run(missing, json({}), undefined, 'repair')).toMatchObject({status: 400, calls: []});
    const r = await run({...missing, source_event_id: null}, json({}));
    expect(r.status).toBe(503);
    expect(r.calls).toHaveLength(1);
  });
});
