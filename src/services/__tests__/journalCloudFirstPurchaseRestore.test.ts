/** @jest-environment node */
import {restoreFirstPurchase} from '../../../supabase/functions/_shared/journalCloudFirstPurchaseRestore';

const owner = '00000000-0000-4000-8000-000000000001';
const ticket = '00000000-0000-4000-8000-000000000002';
const config = {url: 'https://db.invalid', anonKey: 'public', serviceKey: 'sb_secret_test', projectId: 'journal', revenueCatKey: 'provider'};
const active = {customer_id: owner, original_customer_id: owner, store: 'app_store', environment: 'production',
  entitlements: {items: [{lookup_key: 'journal_cloud'}]}, gives_access: true, current_period_ends_at: Date.now() + 86400000};

function run(items: unknown = [active], claim = {status: 'check_provider', ticket}, auth = Response.json({id: owner, email_confirmed_at: 'confirmed'})) {
  const send = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === '/auth/v1/user') {
      expect(init?.headers).toEqual({Authorization: 'Bearer mobile', apikey: 'public'});
      return auth;
    }
    if (path.endsWith('/journal_cloud_begin_first_purchase_check')) {
      expect(JSON.parse(String(init?.body))).toEqual({p_owner: owner});
      return Response.json(claim);
    }
    if (path.endsWith('/subscriptions')) {
      expect(String(url)).toContain('/customers/' + owner + '/subscriptions?environment=production');
      return items instanceof Response ? items : Response.json({items});
    }
    expect(path).toMatch(/journal_cloud_finish_first_purchase_check$/);
    expect(init?.headers).toMatchObject({apikey: config.serviceKey});
    expect(JSON.parse(String(init?.body))).toEqual({p_ticket: ticket, p_owner: owner,
      p_expires_at: new Date(active.current_period_ends_at).toISOString(), p_evidence_sha256: expect.stringMatching(/^[0-9a-f]{64}$/)});
    return Response.json('recovered');
  });
  const request = new Request('https://edge.invalid/restore', {method: 'POST', headers: {Authorization: 'Bearer mobile'}});
  return {response: restoreFirstPurchase(request, config, send), send};
}

it.each(['app_store', 'play_store'])('recovers a verified first subscription from %s', async store => {
  const {response, send} = run([{...active, store}]);
  expect(await (await response).json()).toEqual({status: 'recovered'});
  expect(send).toHaveBeenCalledTimes(4);
});
it.each([{environment: 'sandbox'}, {original_customer_id: ticket}, {customer_id: ticket}, {store: 'promotional'},
  {gives_access: false}, {entitlements: {items: []}}])('skips subscriptions outside the restore criteria %j', async changes => {
  const {response, send} = run([{...active, ...changes}]);
  expect(await (await response).json()).toEqual({status: 'no_active_subscription'});
  expect(send).toHaveBeenCalledTimes(3);
});
it.each(['existing_records', 'retry_later'])('stops before provider calls for %s', async status => {
  const {response, send} = run([], {status, ticket});
  expect(await (await response).json()).toEqual({status});
  expect(send).toHaveBeenCalledTimes(2);
});
it.each([
  {input: new Response(null, {status: 429})},
  {input: [{...active, current_period_ends_at: 1}]},
  {input: [{...active, ends_at: 1}]},
  {input: [{...active, current_period_ends_at: null}]},
])(
  'fails closed when current evidence is unavailable', async ({input}) => {
    const {response, send} = run(input);
    expect((await response).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(3);
  });
it('requires a confirmed account before touching billing', async () => {
  const {response, send} = run([], undefined, Response.json({id: owner, is_anonymous: true}));
  expect((await response).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(1);
});


it.each([
  ['app_store', 'play_store'],
  ['play_store', 'app_store'],
])('restores through %s when the same owner’s %s subscription has expired', async (paidStore, endedStore) => {
  const expired = {...active, store: endedStore, gives_access: false, current_period_ends_at: 1};
  const {response} = run([expired, {...active, store: paidStore}]);
  expect(await (await response).json()).toEqual({status: 'recovered'});
});
