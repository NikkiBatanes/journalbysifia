import type {
  CustomerInfo,
  MakePurchaseResult,
  PurchasesOfferings,
} from 'react-native-purchases';

import {
  JournalCloudAccountRequiredError,
  JournalCloudBillingCoordinator,
  hasActiveJournalCloudEntitlement,
  toJournalCloudEntitlementSnapshot,
  toJournalCloudOfferingSnapshot,
  toJournalCloudPlanSnapshots,
  validateJournalCloudOffering,
  type JournalCloudBillingSdk,
} from '../journalCloudBillingService';

const customerInfo = (active = false): CustomerInfo =>
  ({
    entitlements: {
      active: active
        ? {
            journal_cloud: {
              expirationDate: '2027-01-01T00:00:00Z',
              willRenew: true,
            },
          }
        : {},
    },
  } as unknown as CustomerInfo);

const createSdk = (): jest.Mocked<JournalCloudBillingSdk> => ({
  setLogLevel: jest.fn().mockResolvedValue(undefined),
  configure: jest.fn(),
  logIn: jest.fn().mockResolvedValue({}),
  logOut: jest.fn().mockResolvedValue(customerInfo()),
  invalidateCustomerInfoCache: jest.fn().mockResolvedValue(undefined),
  getCustomerInfo: jest.fn().mockResolvedValue(customerInfo()),
  getOfferings: jest.fn().mockResolvedValue({} as PurchasesOfferings),
  purchasePackage: jest.fn().mockResolvedValue({
    productIdentifier: 'app.journal.sifia.cloud.annual',
    customerInfo: customerInfo(true),
    transaction: {},
  } as MakePurchaseResult),
  restorePurchases: jest.fn().mockResolvedValue(customerInfo(true)),
});

const createCoordinator = (
  sdk: jest.Mocked<JournalCloudBillingSdk>,
  apiKey = 'appl_public_test_key',
  readAppStoreProduct?: () => Promise<string | null>,
) =>
  new JournalCloudBillingCoordinator(sdk, {
    platform: 'ios',
    apiKey,
    entitlementIdentifier: 'journal_cloud',
    debugLogging: false,
  }, readAppStoreProduct);

const offering = {
  identifier: 'default',
  availablePackages: [
    {
      identifier: '$rc_monthly',
      packageType: 'MONTHLY',
      product: {
        identifier: 'app.journal.sifia.cloud.monthly',
        priceString: '₱59.00',
        currencyCode: 'PHP',
        subscriptionPeriod: 'P1M',
      },
    },
    {
      identifier: '$rc_annual',
      packageType: 'ANNUAL',
      product: {
        identifier: 'app.journal.sifia.cloud.annual',
        priceString: '₱349.00',
        currencyCode: 'PHP',
        subscriptionPeriod: 'P1Y',
      },
    },
  ],
} as unknown as NonNullable<PurchasesOfferings['current']>;

describe('JournalCloudBillingCoordinator', () => {
  it.each(['annual', 'monthly'])('reports a verified device %s purchase without granting the Journal account access', async period => {
    const sdk = createSdk();
    sdk.restorePurchases.mockResolvedValue(customerInfo(false));
    const device = jest.fn().mockResolvedValue('app.journal.sifia.cloud.' + period);
    const billing = createCoordinator(sdk, undefined, device);
    await billing.syncIdentity('journal-id');
    const expected = {active: false, billingPeriod: null, appStorePeriod: period};
    await expect(billing.getEntitlementSnapshot('journal-id')).resolves.toMatchObject(expected);
    await expect(billing.restorePurchases()).resolves.toMatchObject(expected);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(device).toHaveBeenCalledTimes(2);
  });

  it('keeps an unavailable device verification distinct from an empty subscription list', async () => {
    const device = jest.fn().mockRejectedValue(new Error('Store verification unavailable'));
    const billing = createCoordinator(createSdk(), undefined, device);
    await billing.syncIdentity('journal-id');
    await expect(billing.getEntitlementSnapshot('journal-id')).rejects.toThrow('Store verification unavailable');
  });

  it('uses the account’s store management link only for an active entitlement', () => {
    const managementURL = 'https://apps.apple.com/account/subscriptions';
    expect(toJournalCloudEntitlementSnapshot({...customerInfo(true), managementURL}).managementURL).toBe(managementURL);
    expect(toJournalCloudEntitlementSnapshot({...customerInfo(false), managementURL}).managementURL).toBeUndefined();
  });

  it('refreshes customer info only for the signed-in Journal ID', async () => {
    const sdk = createSdk();
    const billing = createCoordinator(sdk);
    await billing.syncIdentity('journal-owner');
    expect(await billing.getEntitlementSnapshot('different-owner', true)).toBeNull();
    expect(sdk.invalidateCustomerInfoCache).not.toHaveBeenCalled();
    await billing.getEntitlementSnapshot('journal-owner', true);
    expect(sdk.invalidateCustomerInfoCache.mock.invocationCallOrder[0])
      .toBeLessThan(sdk.getCustomerInfo.mock.invocationCallOrder[0]);
    expect(sdk.restorePurchases).not.toHaveBeenCalled();
  });

  it('remembers a linked purchase only for its signed-in session and clears it on an active receipt', async () => {
    const sdk = createSdk();
    const billing = createCoordinator(sdk);
    await billing.syncIdentity('a');
    billing.setPurchaseConflict('a', true);
    await billing.getEntitlementSnapshot('a');
    expect(billing.hasPurchaseConflict('a')).toBe(true);
    expect(billing.hasPurchaseConflict('b')).toBe(false);
    sdk.getCustomerInfo.mockResolvedValueOnce(customerInfo(true));
    await billing.getEntitlementSnapshot('a');
    expect(billing.hasPurchaseConflict('a')).toBe(false);
    billing.setPurchaseConflict('a', true);
    await billing.syncIdentity(null);
    await billing.syncIdentity('a');
    expect(billing.hasPurchaseConflict('a')).toBe(false);
  });

  it('stays disabled when no public SDK key is configured', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk, '');

    await coordinator.syncIdentity('user-a');

    expect(coordinator.isConfigured()).toBe(false);
    expect(sdk.configure).not.toHaveBeenCalled();
    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  it('configures once with the signed-in Supabase user ID', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);

    await coordinator.syncIdentity(' user-a ');
    await coordinator.syncIdentity('user-a');

    expect(sdk.configure).toHaveBeenCalledTimes(1);
    expect(sdk.configure).toHaveBeenCalledWith({
      apiKey: 'appl_public_test_key',
      appUserID: 'user-a',
    });
    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  it('identifies an anonymous session after sign-in and logs out on app sign-out', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);

    await coordinator.syncIdentity(null);
    await coordinator.syncIdentity('user-a');
    await coordinator.syncIdentity(null);

    expect(sdk.configure).toHaveBeenCalledWith({
      apiKey: 'appl_public_test_key',
    });
    expect(sdk.logIn).toHaveBeenCalledWith('user-a');
    expect(sdk.logOut).toHaveBeenCalledTimes(1);
  });

  it('switches directly between authenticated accounts', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);

    await coordinator.syncIdentity('user-a');
    await coordinator.syncIdentity('user-b');

    expect(sdk.logIn).toHaveBeenCalledWith('user-b');
    expect(sdk.logOut).not.toHaveBeenCalled();
  });

  it('requires an account before restoring purchases', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);

    await coordinator.syncIdentity(null);

    await expect(coordinator.restorePurchases()).rejects.toBeInstanceOf(
      JournalCloudAccountRequiredError,
    );
    expect(sdk.restorePurchases).not.toHaveBeenCalled();
  });

  it('returns the active Journal Cloud entitlement after restore', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);

    await coordinator.syncIdentity('user-a');

    await expect(coordinator.restorePurchases()).resolves.toEqual({
      active: true,
      entitlementIdentifier: 'journal_cloud',
      expirationDate: '2027-01-01T00:00:00Z',
      willRenew: true,
      billingPeriod: null,
      sandboxStore: null,
    });
  });

  it('skips the store restore when sign-out has been requested', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);
    await coordinator.syncIdentity('user-a');

    const signOut = coordinator.syncIdentity(null);
    await expect(coordinator.restorePurchases()).rejects.toBeInstanceOf(
      JournalCloudAccountRequiredError,
    );
    await signOut;
    expect(sdk.restorePurchases).not.toHaveBeenCalled();
  });

  it('discards an in-flight restore on account switch and allows the new account to retry', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);
    await coordinator.syncIdentity('user-a');
    let finishStoreRestore!: (info: CustomerInfo) => void;
    const storeResponse = new Promise<CustomerInfo>(resolve => {
      finishStoreRestore = resolve;
    });
    sdk.restorePurchases.mockReturnValueOnce(storeResponse);

    const restore = coordinator.restorePurchases();
    await Promise.resolve();
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);
    const switchAccount = coordinator.syncIdentity('user-b');
    await Promise.resolve();
    expect(sdk.logIn).not.toHaveBeenCalled();
    finishStoreRestore(customerInfo(true));
    await expect(restore).rejects.toBeInstanceOf(
      JournalCloudAccountRequiredError,
    );
    await switchAccount;

    sdk.restorePurchases.mockResolvedValueOnce(customerInfo(false));
    await expect(coordinator.restorePurchases()).resolves.toMatchObject({
      active: false,
      willRenew: false,
      billingPeriod: null,
      sandboxStore: null,
    });
  });

  it('requires an account before starting a purchase', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);

    await coordinator.syncIdentity(null);

    await expect(coordinator.purchasePlan('annual')).rejects.toBeInstanceOf(
      JournalCloudAccountRequiredError,
    );
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it('skips checkout if the account changes while prices load', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);
    await coordinator.syncIdentity('user-a');
    let finishOfferings!: (value: PurchasesOfferings) => void;
    sdk.getOfferings.mockReturnValueOnce(new Promise(resolve => { finishOfferings = resolve; }));
    const purchase = coordinator.purchasePlan('annual');
    await coordinator.syncIdentity('user-b');
    finishOfferings({current: offering} as PurchasesOfferings);
    await expect(purchase).rejects.toBeInstanceOf(JournalCloudAccountRequiredError);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it('keeps checkout on its original store identity and discards a late result after sign-out', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);
    await coordinator.syncIdentity('user-a');
    sdk.getOfferings.mockResolvedValue({current: offering} as PurchasesOfferings);
    let sheetOpened!: () => void;
    const opened = new Promise<void>(resolve => { sheetOpened = resolve; });
    let finishPurchase!: (value: MakePurchaseResult) => void;
    sdk.purchasePackage.mockImplementationOnce(() => {
      sheetOpened();
      return new Promise(resolve => { finishPurchase = resolve; });
    });
    const purchase = coordinator.purchasePlan('annual');
    await opened;
    const signOut = coordinator.syncIdentity(null);
    expect(sdk.logOut).not.toHaveBeenCalled();
    finishPurchase({productIdentifier: 'app.journal.sifia.cloud.annual', customerInfo: customerInfo(true)} as MakePurchaseResult);
    await expect(purchase).rejects.toBeInstanceOf(JournalCloudAccountRequiredError);
    await signOut;
    expect(sdk.logOut).toHaveBeenCalledTimes(1);
  });

  it('purchases only the validated selected package and requires server confirmation', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);
    sdk.getOfferings.mockResolvedValue({
      current: offering,
    } as PurchasesOfferings);

    await coordinator.syncIdentity('user-a');

    await expect(coordinator.purchasePlan('annual')).resolves.toEqual({
      productIdentifier: 'app.journal.sifia.cloud.annual',
      clientEntitlement: {
        active: true,
        entitlementIdentifier: 'journal_cloud',
        expirationDate: '2027-01-01T00:00:00Z',
        willRenew: true,
        billingPeriod: null,
        sandboxStore: null,
      },
      serverConfirmationRequired: true,
    });
    expect(sdk.purchasePackage).toHaveBeenCalledWith(
      offering.availablePackages[1],
    );
  });

  it('refuses to purchase from an incomplete or unexpected catalog', async () => {
    const sdk = createSdk();
    const coordinator = createCoordinator(sdk);
    sdk.getOfferings.mockResolvedValue({
      current: null,
    } as PurchasesOfferings);

    await coordinator.syncIdentity('user-a');

    await expect(coordinator.purchasePlan('monthly')).rejects.toThrow(
      'Journal Cloud store catalog is unavailable',
    );
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });
});

describe('Journal Cloud entitlement helpers', () => {
  it.each([
    ['app.journal.sifia.cloud.monthly', null, 'monthly'],
    ['app.journal.sifia.cloud.annual', null, 'annual'],
    ['journal_cloud', 'monthly', 'monthly'],
    ['journal_cloud:annual', null, 'annual'],
    ['unrecognized', null, null],
  ])('reads the plan from the active product %s and base plan %s', (productIdentifier, productPlanIdentifier, expected) => {
    const info = {entitlements: {active: {journal_cloud: {productIdentifier, productPlanIdentifier}}}} as unknown as CustomerInfo;
    expect(toJournalCloudEntitlementSnapshot(info).billingPeriod).toBe(expected);
  });

  it('reports the issuing store only for an active sandbox receipt', () => {
    for (const isSandbox of [true, false]) {
      const info = {entitlements: {active: {journal_cloud: {isSandbox, store: 'PLAY_STORE'}}}} as unknown as CustomerInfo;
      expect(toJournalCloudEntitlementSnapshot(info).sandboxStore).toBe(isSandbox ? 'PLAY_STORE' : null);
    }
  });

  it('treats only the named active entitlement as active', () => {
    expect(hasActiveJournalCloudEntitlement(customerInfo(true))).toBe(true);
    expect(hasActiveJournalCloudEntitlement(customerInfo(false))).toBe(false);
    expect(toJournalCloudEntitlementSnapshot(customerInfo(false))).toEqual({
      active: false,
      entitlementIdentifier: 'journal_cloud',
      expirationDate: null,
      willRenew: false,
      billingPeriod: null,
      sandboxStore: null,
    });
  });
});

describe('Journal Cloud offering helpers', () => {
  const androidOffering = {
    identifier: 'default',
    availablePackages: [
      {
        identifier: '$rc_monthly',
        packageType: 'MONTHLY',
        product: {
          identifier: 'journal_cloud:monthly',
          priceString: '₱59.00',
          currencyCode: 'PHP',
          subscriptionPeriod: 'P1M',
        },
      },
      {
        identifier: '$rc_annual',
        packageType: 'ANNUAL',
        product: {
          identifier: 'journal_cloud:annual',
          priceString: '₱349.00',
          currencyCode: 'PHP',
          subscriptionPeriod: 'P1Y',
        },
      },
    ],
  } as unknown as NonNullable<PurchasesOfferings['current']>;

  it.each(['monthly', 'annual'] as const)(
    'checks the Play base plan for %s purchases',
    async plan => {
      const sdk = createSdk();
      const billing = new JournalCloudBillingCoordinator(sdk, {
        platform: 'android',
        apiKey: 'goog_public_test_key',
        entitlementIdentifier: 'journal_cloud',
        debugLogging: false,
      });
      sdk.getOfferings.mockResolvedValue({
        current: androidOffering,
      } as PurchasesOfferings);
      const info = customerInfo(true);
      const receipt = (basePlan: string): MakePurchaseResult => ({
        productIdentifier: 'journal_cloud',
        transaction: {
          productIdentifier: 'journal_cloud',
          transactionIdentifier: 'test-order',
          purchaseDate: '2026-11-28T03:00:00Z',
          purchaseToken: null,
          originalJson: null,
          signature: null,
        },
        customerInfo: {
          ...info,
          entitlements: {
            ...info.entitlements,
            active: {
              journal_cloud: {
                ...info.entitlements.active.journal_cloud,
                store: 'PLAY_STORE',
                productIdentifier: 'journal_cloud',
                productPlanIdentifier: basePlan,
              },
            },
          },
        },
      });
      await billing.syncIdentity('user-a');
      sdk.purchasePackage.mockResolvedValueOnce(receipt(plan));
      await expect(billing.purchasePlan(plan)).resolves.toMatchObject({
        productIdentifier: `journal_cloud:${plan}`,
        serverConfirmationRequired: true,
      });
      sdk.purchasePackage.mockResolvedValueOnce(
        receipt(plan === 'monthly' ? 'annual' : 'monthly'),
      );
      await expect(billing.purchasePlan(plan)).rejects.toThrow(
        'unexpected Journal Cloud product',
      );
    },
  );

  it('keeps only safe catalog fields for the paywall read path', () => {
    expect(toJournalCloudOfferingSnapshot(offering)).toEqual({
      offeringIdentifier: 'default',
      packages: [
        {
          packageIdentifier: '$rc_monthly',
          packageType: 'MONTHLY',
          productIdentifier: 'app.journal.sifia.cloud.monthly',
          localizedPrice: '₱59.00',
          currencyCode: 'PHP',
          subscriptionPeriod: 'P1M',
        },
        {
          packageIdentifier: '$rc_annual',
          packageType: 'ANNUAL',
          productIdentifier: 'app.journal.sifia.cloud.annual',
          localizedPrice: '₱349.00',
          currencyCode: 'PHP',
          subscriptionPeriod: 'P1Y',
        },
      ],
    });
  });

  it('accepts the expected default monthly and annual catalog', () => {
    expect(
      validateJournalCloudOffering(toJournalCloudOfferingSnapshot(offering)),
    ).toEqual([]);
  });

  it('accepts Google Play base-plan product identifiers', () => {
    const snapshot = toJournalCloudOfferingSnapshot(androidOffering);

    expect(validateJournalCloudOffering(snapshot)).toEqual([]);
    expect(toJournalCloudPlanSnapshots(snapshot)).toEqual([
      {
        billingPeriod: 'annual',
        localizedPrice: '₱349.00',
        productIdentifier: 'journal_cloud:annual',
      },
      {
        billingPeriod: 'monthly',
        localizedPrice: '₱59.00',
        productIdentifier: 'journal_cloud:monthly',
      },
    ]);
  });

  it('builds annual-first display plans using only store-localized prices', () => {
    expect(
      toJournalCloudPlanSnapshots(toJournalCloudOfferingSnapshot(offering)),
    ).toEqual([
      {
        billingPeriod: 'annual',
        localizedPrice: '₱349.00',
        productIdentifier: 'app.journal.sifia.cloud.annual',
      },
      {
        billingPeriod: 'monthly',
        localizedPrice: '₱59.00',
        productIdentifier: 'app.journal.sifia.cloud.monthly',
      },
    ]);
  });

  it('does not invent prices when the store catalog is incomplete', () => {
    expect(toJournalCloudPlanSnapshots(null)).toEqual([]);
    expect(
      toJournalCloudPlanSnapshots({
        offeringIdentifier: 'default',
        packages: [],
      }),
    ).toEqual([]);
  });

  it('reports missing products without treating the catalog as purchase authority', () => {
    expect(validateJournalCloudOffering(null)).toEqual([
      'current_offering_missing',
    ]);
    expect(
      validateJournalCloudOffering({
        offeringIdentifier: 'default',
        packages: [],
      }),
    ).toEqual(['monthly_product_missing', 'annual_product_missing']);
  });

  it('rejects products attached to the wrong standard package', () => {
    expect(
      validateJournalCloudOffering({
        offeringIdentifier: 'default',
        packages: [
          {
            packageIdentifier: '$rc_monthly',
            packageType: 'MONTHLY',
            productIdentifier: 'journal_cloud:annual',
            localizedPrice: '₱349.00',
            currencyCode: 'PHP',
            subscriptionPeriod: 'P1Y',
          },
        ],
      }),
    ).toEqual(['monthly_product_missing', 'annual_product_missing']);
  });
});
