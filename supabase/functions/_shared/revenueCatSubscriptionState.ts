import {JOURNAL_CLOUD_ENTITLEMENT_ID, type RevenueCatEnvironment} from './revenueCatJournalCloud.ts';

interface RevenueCatEntitlementReference {
  lookup_key?: unknown;
}

interface RevenueCatSubscription {
  id?: unknown;
  customer_id?: unknown;
  original_customer_id?: unknown;
  gives_access?: unknown;
  store?: unknown;
  status?: unknown;
  environment?: unknown;
  current_period_ends_at?: unknown;
  ends_at?: unknown;
  entitlements?: {items?: unknown; next_page?: unknown} | null;
}

interface RevenueCatSubscriptionList {
  items?: unknown;
  next_page?: unknown;
}

export interface JournalCloudSubscriptionState {
  active: boolean;
  expiresAtMs: number | null;
}

export class RevenueCatApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'RevenueCatApiError';
  }
}

const readExpiration = (subscription: RevenueCatSubscription, useEarlierEnd = false): number | null => {
  const candidates = [subscription.current_period_ends_at, subscription.ends_at]
    .filter((value): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
  if (!candidates.length) return null;
  return useEarlierEnd ? Math.min(...candidates) : Math.max(...candidates);
};

const hasJournalCloudEntitlement = (subscription: RevenueCatSubscription): boolean => {
  const items = subscription.entitlements?.items;
  if (!Array.isArray(items)) throw new RevenueCatApiError('Missing subscription entitlements');
  for (const item of items) {
    const entitlement = item as RevenueCatEntitlementReference;
    if (typeof entitlement?.lookup_key !== 'string') throw new RevenueCatApiError('Invalid entitlement reference');
    if (entitlement.lookup_key === JOURNAL_CLOUD_ENTITLEMENT_ID) return true;
  }
  if (subscription.entitlements?.next_page) throw new RevenueCatApiError('Incomplete subscription entitlements');
  return false;
};

export const fetchJournalCloudSubscriptionState = async (input: {
  projectId: string;
  customerId: string;
  apiKey: string;
  environment: RevenueCatEnvironment;
  fetchImpl?: typeof fetch;
  apiOrigin?: string;
  maxPages?: number;
  requireOriginalStoreOwner?: boolean;
  expiryCandidate?: {store: string; endsAtMs: number} | null;
}): Promise<JournalCloudSubscriptionState> => {
  const projectId = input.projectId.trim();
  const customerId = input.customerId.trim();
  const apiKey = input.apiKey.trim();
  if (!projectId || !customerId || !apiKey) {
    throw new RevenueCatApiError('RevenueCat reconciliation configuration is incomplete');
  }

  const apiOrigin = new URL(input.apiOrigin ?? 'https://api.revenuecat.com').origin;
  const encodedProject = encodeURIComponent(projectId);
  const encodedCustomer = encodeURIComponent(customerId);
  const expectedPath = `/v2/projects/${encodedProject}/customers/${encodedCustomer}/subscriptions`;
  const environment = input.environment.toLowerCase();
  let nextUrl = new URL(expectedPath, apiOrigin);
  nextUrl.searchParams.set('environment', environment);
  nextUrl.searchParams.set('limit', '100');

  const fetchImpl = input.fetchImpl ?? fetch;
  const maxPages = input.maxPages ?? 20;
  // Share one deadline across every page and its response body. A timeout
  // reaches the webhook retry path before any entitlement is written.
  const signal = AbortSignal.timeout(10_000);
  const visited = new Set<string>();
  let verifiedInactiveEnd: number | null = null;
  const matchingExpirations: Array<number | null> = [];

  for (let page = 0; page < maxPages; page += 1) {
    if (visited.has(nextUrl.href)) {
      throw new RevenueCatApiError('RevenueCat pagination loop detected');
    }
    visited.add(nextUrl.href);

    const response = await fetchImpl(nextUrl, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
    });
    if (!response.ok) {
      throw new RevenueCatApiError('RevenueCat subscription lookup failed', response.status);
    }

    let body: RevenueCatSubscriptionList;
    try {
      body = await response.json() as RevenueCatSubscriptionList;
    } catch {
      throw new RevenueCatApiError('RevenueCat returned invalid JSON', response.status);
    }
    if (!Array.isArray(body.items)) {
      throw new RevenueCatApiError('RevenueCat returned an invalid subscription list', response.status);
    }

    for (const rawItem of body.items) {
      const subscription = rawItem as RevenueCatSubscription;
      if (!subscription || !['sandbox', 'production'].includes(String(subscription.environment))) {
        throw new RevenueCatApiError('Invalid subscription environment');
      }
      if (subscription.environment !== environment || !hasJournalCloudEntitlement(subscription)) continue;
      if (input.requireOriginalStoreOwner && (
        subscription.customer_id !== customerId || subscription.original_customer_id !== customerId ||
        (subscription.store !== 'app_store' && subscription.store !== 'play_store')
      )) continue;
      if (typeof subscription.gives_access !== 'boolean') throw new RevenueCatApiError('Unknown subscription access');
      if (subscription.gives_access === true) {
        matchingExpirations.push(readExpiration(subscription, input.requireOriginalStoreOwner));
      } else if (input.expiryCandidate && subscription.gives_access === false &&
          subscription.status === 'expired' && subscription.store === input.expiryCandidate.store &&
          subscription.ends_at === input.expiryCandidate.endsAtMs) {
        verifiedInactiveEnd = input.expiryCandidate.endsAtMs;
      }
    }

    if (body.next_page === null || body.next_page === undefined || body.next_page === '') {
      const finiteExpirations = matchingExpirations.filter((value): value is number => value !== null);
      if (!matchingExpirations.length) return {active: false, expiresAtMs: verifiedInactiveEnd};
      return {
        active: true,
        expiresAtMs: finiteExpirations.length > 0 ? Math.max(...finiteExpirations) : null,
      };
    }
    if (typeof body.next_page !== 'string') {
      throw new RevenueCatApiError('RevenueCat returned an invalid pagination cursor');
    }

    const candidate = new URL(body.next_page, apiOrigin);
    const cursorEnvironment = candidate.searchParams.get('environment');
    if (
      candidate.origin !== apiOrigin ||
      candidate.pathname !== expectedPath ||
      (cursorEnvironment !== null && cursorEnvironment !== environment)
    ) {
      throw new RevenueCatApiError('RevenueCat returned an unsafe pagination URL');
    }
    // RevenueCat's documented next_page example omits the original environment
    // filter. Reapply it so later pages cannot broaden a production-only lookup.
    candidate.searchParams.set('environment', environment);
    nextUrl = candidate;
  }

  throw new RevenueCatApiError('RevenueCat pagination exceeded its safety limit');
};
