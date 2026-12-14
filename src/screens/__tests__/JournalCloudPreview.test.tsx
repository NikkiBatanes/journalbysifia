import React from 'react';
import {AppState, DeviceEventEmitter, Platform} from 'react-native';
import {act, fireEvent, render} from '@testing-library/react-native';
import JournalCloudScreen from '../JournalCloudScreen';

const mockSettings = {JOURNAL_CLOUD_PRODUCTION_PURCHASE: false, JOURNAL_CLOUD_STORE_TEST: false, JOURNAL_CLOUD_PRODUCTION_RESTORE: false};
const mockVerify = jest.fn();
const mockStorageUsage = jest.fn();
const mockDeadline = jest.fn().mockResolvedValue(null);
const mockAccess = jest.fn().mockResolvedValue('inactive');
jest.mock('../../services/journalSubscriberBackupHistory', () => ({listSubscriberBackups: jest.fn().mockResolvedValue([])}));
jest.mock('../../services/journalCloudEntitlementService', () => ({
  readSubscriberRecoveryDeadline: (owner: string) => mockDeadline(owner),
  readSubscriberStorageUsage: (owner: string) => mockStorageUsage(owner),
  readJournalCloudBackupAccess: (owner: string) => mockAccess(owner),
  restoreJournalCloudServerAccess: (owner: string) => mockVerify(owner),
}));
const mockPreviewBackup = jest.fn();
const mockRestoreCopy = jest.fn();
jest.mock('../../services/journalSubscriberBackupPreview', () => ({restoreSubscriberNoteCopy: (...args: unknown[]) => mockRestoreCopy(...args), previewSubscriberBackup: (...args: unknown[]) => mockPreviewBackup(...args)}));
jest.mock('../../services/journalSubscriberAutomaticBackup', () => ({subscriberAutomaticStatus: async () => ({enabled: false, issue: null})}));
jest.mock('../../services/journalSubscriberBackupUpload', () => ({uploadSubscriberBackup: jest.fn(), countPendingSubscriberBackups: jest.fn(async () => 0)}));
jest.mock('../../services/journalSubscriberEnrollment', () => ({hasConfirmedSubscriberEnrollment: jest.fn(async () => false), startSubscriberEnrollment: jest.fn(), confirmSubscriberEnrollment: jest.fn(), recoverSubscriberEnrollment: jest.fn()}));
let mockConflictOwner: string | null = null;
beforeEach(() => { mockConflictOwner = null; });
const mockPurchase = jest.fn();
const mockRestore = jest.fn();
const mockBillingOwner = jest.fn();
const mockStoreReceipt = jest.fn().mockResolvedValue({active: false, billingPeriod: null, sandboxStore: null});
jest.mock('../../config/environment', () => ({get ENV() { return mockSettings; }}));

jest.mock('../../components/common/ThemedText', () => require('react-native').Text);
jest.mock('uuid', () => ({v4: require('node:crypto').randomUUID}));
jest.mock('../../theme/ThemeContext', () => ({useTheme: () => ({colors: {text: 'black'}})}));
const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({goBack: jest.fn(), navigate: mockNavigate}), useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb])}));
const mockAuth = jest.fn((): {user: {id: string; email?: string; email_confirmed_at?: string} | null} => ({user: null}));
jest.mock('../../context/IndustryStandardAuthContext', () => ({useAuth: () => mockAuth()}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('../../services/journalCloudBillingService', () => ({
  journalCloudBillingService: {
    hasPurchaseConflict: (owner: string | null) => Boolean(owner && mockConflictOwner === owner),
    setPurchaseConflict: (owner: string, value: boolean) => { mockConflictOwner = value ? owner : null; },
    getEntitlementSnapshot: (owner: string) => mockStoreReceipt(owner), getCurrentOfferingSnapshot: async () => ({}), purchasePlan: (...args: unknown[]) => mockPurchase(...args), restorePurchases: () => mockRestore(), getAuthenticatedUserId: () => mockBillingOwner()},
  validateJournalCloudOffering: () => [],
  toJournalCloudPlanSnapshots: () => [
    {productIdentifier: 'monthly', billingPeriod: 'monthly', localizedPrice: '₱59'},
    {productIdentifier: 'annual', billingPeriod: 'annual', localizedPrice: '₱349'},
  ],
}));

it('opens Journal Cloud before the offer and returns there when the offer is dismissed', async () => {
  const page = render(<JournalCloudScreen />);
  expect(await page.findByText('Journal Cloud')).toBeTruthy();
  expect(page.queryByText('Choose a plan')).toBeNull();
  expect(page.queryByText('Local backup & restore')).toBeNull();
  fireEvent.press(page.getByText('View cloud plans'));
  expect(await page.findByText('Choose a plan')).toBeTruthy();
  fireEvent.press(page.getByText('Not now'));
  expect(page.getByText('Journal Cloud')).toBeTruthy();
  expect(page.queryByText('Choose a plan')).toBeNull();
});

it('shows optional cloud plans to a signed-out journal owner and keeps preview checkout disabled for both periods', async () => {
  const page = render(<JournalCloudScreen />);
  fireEvent.press(await page.findByText('View cloud plans'));
  expect(await page.findByLabelText('Subscription checkout coming soon')).toBeDisabled();
  expect(page.getByText(/one-time app purchase includes journaling on this device/)).toBeTruthy();
  expect(page.getByText(/you can create an account here/)).toBeTruthy();
  expect(await page.findByLabelText('Monthly plan, ₱59')).toBeTruthy();
  expect(page.getByLabelText('Annual plan, ₱349')).toBeTruthy();
  expect(page.queryByText(/final price for your country/i)).toBeNull();
  fireEvent.press(page.getByLabelText('Monthly plan, ₱59'));
  expect(page.getByLabelText('Subscription checkout coming soon')).toBeDisabled();
  expect(page.getByLabelText('Restore purchases, not yet available')).toBeDisabled();
});

it('keeps checkout and restore in preview for a signed-in Journal account', async () => {
  mockAuth.mockReturnValue({user: {id: 'preview-test'}});
  try {
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    expect(await page.findByLabelText('Subscription checkout coming soon')).toBeDisabled();
    expect(page.getByText('Your Journal account')).toBeTruthy();
    fireEvent.press(await page.findByLabelText(/Monthly plan/));
    expect(page.getByLabelText('Subscription checkout coming soon')).toBeDisabled();
    expect(page.getByLabelText('Restore purchases, not yet available')).toBeDisabled();
  } finally {
    mockAuth.mockReturnValue({user: null});
  }
});

describe('internal store checkout', () => {
  const tester = {
    id: 'qa-user', email: 'journal-first-device-qa-26@example.org', email_confirmed_at: 'confirmed',
  };
  beforeEach(() => {
    jest.clearAllMocks();
    mockVerify.mockResolvedValue('inactive');
    mockSettings.JOURNAL_CLOUD_STORE_TEST = true;
    mockAuth.mockReturnValue({user: tester});
    mockBillingOwner.mockReturnValue(tester.id);
  });
  afterEach(() => {
    mockSettings.JOURNAL_CLOUD_STORE_TEST = false;
    mockAuth.mockReturnValue({user: null});
  });

  it.each([
    {...tester, email: 'other@example.org'},
    {...tester, email_confirmed_at: undefined},
    {...tester, email: 'journal-first-android-qa-31@example.org'},
  ])('keeps other accounts in preview', async user => {
    mockAuth.mockReturnValue({user});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    expect(await page.findByLabelText('Subscription checkout coming soon')).toBeDisabled();
    expect(page.getByLabelText('Restore purchases, not yet available')).toBeDisabled();
  });

  it('disables the QA account in a regular release', async () => {
    mockSettings.JOURNAL_CLOUD_STORE_TEST = false;
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    expect(await page.findByLabelText('Subscription checkout coming soon')).toBeDisabled();
  });

  describe('second Android practice account', () => {
    const previousOS = Platform.OS;
    const secondary = {...tester, id: 'restore-only', email: 'journal-recovery-qa-b343a0fd@example.org'};
    beforeEach(() => {
      Platform.OS = 'android';
      mockAuth.mockReturnValue({user: secondary});
      mockBillingOwner.mockReturnValue(secondary.id);
    });
    afterEach(() => { Platform.OS = previousOS; });

    it.each([
      ['linked receipt', /We couldn’t confirm your subscription/],
      ['inactive', /no active Journal Cloud/],
      ['unexpected entitlement', /Check receipt ownership/],
    ] as const)('reports %s without requesting production access', async (result, message) => {
      if (result === 'linked receipt') {
        mockRestore.mockRejectedValueOnce({code: '13'});
      } else {
        mockRestore.mockResolvedValueOnce({active: result !== 'inactive', sandboxStore: 'PLAY_STORE'});
      }
      const page = render(<JournalCloudScreen />);
      fireEvent.press(await page.findByText('View cloud plans'));
      expect(await page.findByLabelText('Subscription checkout coming soon')).toBeDisabled();
      fireEvent.press(page.getByLabelText('Restore purchases'));
      expect(await page.findByText(message)).toBeTruthy();
      expect(mockRestore).toHaveBeenCalledTimes(1);
      expect(mockPurchase).not.toHaveBeenCalled();
      expect(mockVerify).not.toHaveBeenCalled();
    });

    it.each(['regular build', 'unconfirmed email', 'iOS'])('keeps the test button closed for %s', async condition => {
      if (condition === 'regular build') mockSettings.JOURNAL_CLOUD_STORE_TEST = false;
      if (condition === 'unconfirmed email') mockAuth.mockReturnValue({user: {...secondary, email_confirmed_at: undefined}});
      if (condition === 'iOS') Platform.OS = 'ios';
      const page = render(<JournalCloudScreen />);
      expect(await page.findByLabelText('Restore purchases, not yet available')).toBeDisabled();
    });
  });

  it('sends a selected monthly purchase once and restores a sandbox receipt', async () => {
    const receipt = {active: true, sandboxStore: 'APP_STORE'};
    let finish!: () => void;
    mockPurchase.mockReturnValue(new Promise(resolve => { finish = () => resolve({clientEntitlement: receipt}); }));
    mockRestore.mockResolvedValue(receipt);
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    fireEvent.press(await page.findByLabelText(/Monthly plan/));
    fireEvent.press(page.getByLabelText('Get the monthly plan'));
    fireEvent.press(page.getByLabelText('Get the monthly plan'));
    expect(mockPurchase.mock.calls).toEqual([['monthly']]);
    await act(async () => finish());
    expect(page.getByText('Subscription confirmed.')).toBeTruthy();
    fireEvent.press(page.getByLabelText('Check backup access'));
    expect(await page.findByText('Journal Cloud subscription restored.')).toBeTruthy();
    expect(mockVerify).toHaveBeenCalledWith(tester.id);
  });

  it('restores through the Android screen for the verified Play tester', async () => {
    const previousOS = Platform.OS;
    const select = jest.spyOn(Platform, 'select').mockImplementation(spec => spec.android);
    try {
      Platform.OS = 'android';
      mockAuth.mockReturnValue({user: {...tester, email: 'journal-first-android-qa-31@example.org'}});
      mockRestore.mockResolvedValue({active: true, sandboxStore: 'PLAY_STORE'});
      const page = render(<JournalCloudScreen />);
      fireEvent.press(await page.findByText('View cloud plans'));
      await page.findByLabelText('Annual plan, ₱349');
      fireEvent.press(page.getByLabelText('Restore purchases'));
      expect(await page.findByText('Journal Cloud subscription restored.')).toBeTruthy();
      expect(mockVerify).toHaveBeenCalledWith(tester.id);
    } finally {
      select.mockRestore();
      Platform.OS = previousOS;
    }
  });

  it.each([
    ['active', /Unexpected result/],
    ['retry_later', /in progress/],
  ])('reports the server result when the sandbox account returns %s', async (status, message) => {
    mockVerify.mockResolvedValue(status);
    mockRestore.mockResolvedValue({active: true, sandboxStore: 'APP_STORE'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Restore purchases'));
    expect(await page.findByText(message)).toBeTruthy();
  });

  it('allows a retry if the server is unavailable after the store restores', async () => {
    mockVerify.mockRejectedValue(new Error('offline'));
    mockRestore.mockResolvedValue({active: true, sandboxStore: 'APP_STORE'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Restore purchases'));
    expect(await page.findByText(/couldn’t verify/)).toBeTruthy();
    expect(page.getByLabelText('Check backup access')).toBeEnabled();
  });

  it('discards a server result if the billing identity changes during restore', async () => {
    let resolveCheck!: (status: string) => void;
    mockVerify.mockImplementationOnce(() => new Promise(resolve => { resolveCheck = resolve; }));
    mockRestore.mockResolvedValue({active: true, sandboxStore: 'APP_STORE'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Restore purchases'));
    await act(async () => {});
    expect(mockVerify).toHaveBeenCalledWith(tester.id);
    mockBillingOwner.mockReturnValue('different-owner');
    await act(async () => resolveCheck('inactive'));
    expect(page.queryByText(/server confirmed/)).toBeNull();
    expect(page.getByLabelText('Check backup access')).toBeEnabled();
  });

  it('offers restore when Play reports a cancelled sheet after checkout', async () => {
    mockPurchase.mockRejectedValue({userCancelled: true});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    fireEvent.press(await page.findByLabelText('Annual plan, ₱349'));
    fireEvent.press(page.getByLabelText('Get the annual plan'));
    expect(await page.findByText(/If the store confirmed payment/)).toBeTruthy();
    expect(page.getByLabelText('Restore purchases')).toBeEnabled();
  });

  it('directs the tester to the original account if checkout reports a linked receipt', async () => {
    mockPurchase.mockRejectedValueOnce({code: '13'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    fireEvent.press(await page.findByLabelText('Annual plan, ₱349'));
    fireEvent.press(page.getByLabelText('Get the annual plan'));
    expect(await page.findByText(/We couldn’t confirm your subscription/)).toBeTruthy();
    expect(page.queryByText('Choose a plan')).toBeNull();
    expect(page.queryByText('View cloud plans')).toBeNull();
    expect(page.getByLabelText('Restore purchases')).toBeEnabled();
    expect(mockPurchase).toHaveBeenCalledTimes(1);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('requires matching billing identity before opening a store sheet', async () => {
    mockBillingOwner.mockReturnValue('another-user');
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    fireEvent.press(await page.findByLabelText('Annual plan, ₱349'));
    fireEvent.press(page.getByLabelText('Get the annual plan'));
    expect(page.getByText(/account is connecting/)).toBeTruthy();
    expect(mockPurchase).not.toHaveBeenCalled();
  });

  it.each([
    [{active: false, sandboxStore: null}, /no active Journal Cloud/],
    [{active: true, sandboxStore: null}, /matching sandbox receipt/],
    [{active: true, sandboxStore: 'PLAY_STORE'}, /matching sandbox receipt/],
  ] as const)('checks the restored entitlement before confirming it', async (receipt, expected) => {
    mockRestore.mockResolvedValue(receipt);
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    await page.findByLabelText('Annual plan, ₱349');
    fireEvent.press(page.getByLabelText('Restore purchases'));
    expect(await page.findByText(expected)).toBeTruthy();
    expect(mockVerify).toHaveBeenCalledTimes(receipt.active ? 0 : 1);
  });
});


describe('subscriber restore', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = true;
    mockAuth.mockReturnValue({user: {id: 'owner', email_confirmed_at: 'confirmed'}});
    mockBillingOwner.mockReturnValue('owner');
    mockRestore.mockResolvedValue({active: true, sandboxStore: null});
  });
  afterEach(() => {
    mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = false;
    mockAuth.mockReturnValue({user: null});
  });
  it.each(['disconnected', 'offline'])('holds checkout when the store is %s and recovers on retry', async reason => {
    if (reason === 'disconnected') mockStoreReceipt.mockResolvedValueOnce(null);
    else mockStoreReceipt.mockRejectedValueOnce(new Error('Offline'));
    const page = render(<JournalCloudScreen />);
    const retry = await page.findByText('Check again');
    expect(page.queryByText('Choose a plan')).toBeNull();
    mockStoreReceipt.mockResolvedValueOnce({active: true, billingPeriod: 'monthly', sandboxStore: 'APP_STORE'});
    fireEvent.press(retry);
    await page.findByText('Journal Cloud Monthly');
    expect(page.queryByText('Choose a plan')).toBeNull();
    expect(mockPurchase).not.toHaveBeenCalled();
  });
  it('shows the monthly test plan after checkout and on reopen without enabling uploads', async () => {
    const receipt = {active: true, billingPeriod: 'monthly', sandboxStore: 'APP_STORE'};
    mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = true;
    try {
      mockPurchase.mockResolvedValueOnce({clientEntitlement: receipt});
      const page = render(<JournalCloudScreen />);
      fireEvent.press(await page.findByText('View cloud plans'));
      fireEvent.press(await page.findByLabelText(/Monthly plan/));
      fireEvent.press(page.getByLabelText('Get the monthly plan'));
      await page.findByText('Journal Cloud Monthly');
      expect(page.queryByText('Choose a plan')).toBeNull();
      expect(page.queryByText('Local backup & restore')).toBeNull();
      page.unmount();

      mockStoreReceipt.mockResolvedValueOnce(receipt);
      const reopened = render(<JournalCloudScreen />);
      await reopened.findByText('Journal Cloud Monthly');
      expect(reopened.queryByText('Set up first phone')).toBeNull();
      expect(reopened.queryByText('Choose a plan')).toBeNull();
      expect(mockVerify).not.toHaveBeenCalled();
    } finally {
      mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = false;
    }
  });
  it('opens phone setup when monthly purchase verification arrives after checkout', async () => {
    jest.useFakeTimers();
    const previousState = AppState.currentState;
    AppState.currentState = 'active';
    mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = true;
    const page = render(<JournalCloudScreen />);
    try {
      mockPurchase.mockResolvedValueOnce({clientEntitlement: {active: true, billingPeriod: 'monthly', sandboxStore: null}});
      mockVerify.mockResolvedValueOnce('retry_later');
      fireEvent.press(await page.findByText('View cloud plans'));
      fireEvent.press(await page.findByLabelText(/Monthly plan/));
      fireEvent.press(page.getByLabelText('Get the monthly plan'));
      await page.findByText('Journal Cloud Monthly');
      expect(page.queryByText('Set up first phone')).toBeNull();
      mockAccess.mockResolvedValueOnce('active');
      await act(async () => { jest.advanceTimersByTime(3000); });
      expect(page.getByText('Set up first phone')).toBeTruthy();
      expect(page.queryByText(/after a minute/)).toBeNull();
      expect(mockRestore).not.toHaveBeenCalled();
      expect(mockVerify).toHaveBeenCalledTimes(1);
    } finally {
      page.unmount();
      mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = false;
      AppState.currentState = previousState;
      jest.useRealTimers();
    }
  });

  it('keeps the annual store plan visible while the server checks the purchase, then opens phone setup', async () => {
    const receipt = {active: true, billingPeriod: 'annual', sandboxStore: null};
    mockStoreReceipt.mockResolvedValueOnce(receipt);
    mockRestore.mockResolvedValueOnce(receipt);
    mockVerify.mockResolvedValueOnce('active');
    const previousState = AppState.currentState;
    AppState.currentState = 'active';
    try {
      const page = render(<JournalCloudScreen />);
      await page.findByText('Journal Cloud Annual');
      expect(page.queryByText('Set up first phone')).toBeNull();
      expect(page.queryByText('Choose a plan')).toBeNull();
      fireEvent.press(page.getByLabelText('Check backup access'));
      await page.findByText('Journal Cloud subscription restored.');
      expect(page.getByText('Journal Cloud Annual')).toBeTruthy();
      expect(page.getByText('Set up first phone')).toBeTruthy();
    } finally {
      AppState.currentState = previousState;
    }
  });

  it.each([
    ['inactive', 'No active Journal Cloud subscription was verified for this account.'],
    ['active', 'Journal Cloud subscription restored.'],
    ['recovery_only', 'Your subscription has ended. Your existing backups are within the 90-day recovery period.'],
    ['retry_later', 'A subscription check is already in progress. Try again in a minute.'],
  ])('shows the server result for %s', async (status, message) => {
    mockVerify.mockResolvedValue(status);
    mockRestore.mockResolvedValueOnce({active: false, sandboxStore: null});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View cloud plans'));
    expect(await page.findByLabelText('Subscription checkout coming soon')).toBeDisabled();
    fireEvent.press(page.getByLabelText('Restore purchases'));
    expect(await page.findByText(message)).toBeTruthy();
    expect(mockVerify).toHaveBeenCalledWith('owner');
  });
  it('shows the last cloud confirmation on an enrolled phone before the user opens history', async () => {
    const enroll = jest.requireMock('../../services/journalSubscriberEnrollment').hasConfirmedSubscriberEnrollment;
    const list = jest.requireMock('../../services/journalSubscriberBackupHistory').listSubscriberBackups;
    enroll.mockResolvedValueOnce(true);
    mockAccess.mockResolvedValueOnce('active');
    list.mockResolvedValueOnce([{snapshotId: 'confirmed', bytes: 2048, createdAt: '2026-12-01T12:15:00Z'}]);
    const previousState = AppState.currentState;
    AppState.currentState = 'active';
    try {
      const page = render(<JournalCloudScreen />);
      expect(await page.findByText(/Last confirmed cloud backup ·/)).toBeTruthy();
      expect(page.getByText('Off for this phone')).toBeTruthy();
      expect(list).toHaveBeenCalledWith('owner');
    } finally {
      AppState.currentState = previousState;
    }
  });

  it('shows verified subscriber backups in place of the plan picker', async () => {
    mockAccess.mockResolvedValueOnce('active');
    const page = render(<JournalCloudScreen />);
    expect(await page.findByText('Journal Cloud Active')).toBeTruthy();
    expect(page.getByText('View recent backups')).toBeTruthy();
    expect(page.queryByText('Choose a plan')).toBeNull();
    expect(page.queryByText(/coming soon/i)).toBeNull();
  });

  it('shows the available backups after replacement-phone recovery and restores the chosen older note', async () => {
    mockAccess.mockResolvedValueOnce('recovery_only');
    const list = jest.requireMock('../../services/journalSubscriberBackupHistory').listSubscriberBackups;
    const recover = jest.requireMock('../../services/journalSubscriberEnrollment').recoverSubscriberEnrollment;
    const older = {snapshotId: 'older', bytes: 2048, createdAt: '2026-11-26T12:00:00Z'};
    list.mockResolvedValueOnce([{...older, snapshotId: 'newer', bytes: 3072, createdAt: '2026-11-28T12:00:00Z'}, older]);
    recover.mockRejectedValueOnce(new Error('Invalid code')).mockResolvedValueOnce(undefined);
    mockPreviewBackup.mockResolvedValueOnce({records: 1, photos: 1, sessionNote: {title: 'Saved note', date: '2026-11-26'}});
    mockRestoreCopy.mockResolvedValueOnce({added: true});
    const previousState = AppState.currentState;
    AppState.currentState = 'active';
    try {
      const page = render(<JournalCloudScreen />);
      const input = await page.findByLabelText('Saved recovery code');
      act(() => DeviceEventEmitter.emit('journalSubscriberVaultRecovered', 'another-owner'));
      fireEvent.changeText(input, 'aa'.repeat(32));
      fireEvent.press(page.getByText('Recover vault on this phone'));
      await page.findByText(/Couldn’t recover this vault/);
      expect(list).not.toHaveBeenCalled();

      const code = 'bb'.repeat(32);
      fireEvent.changeText(input, code);
      fireEvent.press(page.getByText('Recover vault on this phone'));
      fireEvent.press(await page.findByText(/ · 2 KB$/));
      expect(list).toHaveBeenCalledWith('owner');
      expect(page.queryByLabelText('Saved recovery code')).toBeNull();
      expect(page.getByLabelText('Backup recovery code').props.value).toBe(code);
      fireEvent.press(page.getByText('Preview backup'));
      await page.findByText('Backup contents · 1 entry · 1 photo');
      fireEvent.press(page.getByText('Restore as a separate note'));
      await page.findByText('Session Note restored to Moments.');
      expect(mockRestoreCopy).toHaveBeenCalledWith('owner', older, code, expect.any(Function));
    } finally {
      AppState.currentState = previousState;
    }
  });

  it('backs up a note, refreshes its quota, and restores the selected version through the subscriber screen', async () => {
    const owner = 'owner';
    const code = 'ab'.repeat(32);
    const note = {id: 'note-1', title: 'Retreat notes', selected_date: '2026-11-28'};
    const largeNote = {...note, id: 'note-large', title: 'Photo journal'};
    const backup = {snapshotId: 'archive-1', bytes: 2048, createdAt: '2026-11-28T12:00:00Z'};
    let stored = false;
    mockAccess.mockResolvedValueOnce('active');
    mockStorageUsage.mockImplementation(async () => ({allocated: stored ? backup.bytes : 0, limit: 5368709120}));
    jest.requireMock('../../services/journalSubscriberEnrollment').hasConfirmedSubscriberEnrollment.mockResolvedValueOnce(true);
    jest.doMock('../../services/journalSavedSessionNoteSnapshot', () => ({listSavedSessionNotes: async () => [largeNote, note]}));
    const upload = jest.requireMock('../../services/journalSubscriberBackupUpload').uploadSubscriberBackup;
    upload.mockResolvedValueOnce('too_large');
    upload.mockImplementationOnce(async () => {
      stored = true;
      DeviceEventEmitter.emit('journalSubscriberBackupStored', owner);
      return 'stored';
    });
    const list = jest.requireMock('../../services/journalSubscriberBackupHistory').listSubscriberBackups;
    list.mockResolvedValueOnce([]).mockImplementationOnce(async () => stored ? [backup] : []);
    mockPreviewBackup.mockResolvedValueOnce({records: 1, photos: 1, sessionNote: {title: note.title, date: note.selected_date}});
    mockRestoreCopy.mockResolvedValueOnce({added: true});
    const previousState = AppState.currentState;
    AppState.currentState = 'active';
    try {
      const page = render(<JournalCloudScreen />);
      await page.findByText('0 B of 5 GB used, including pending uploads');
      const initialRequests = list.mock.calls.length;
      await act(async () => { DeviceEventEmitter.emit('journalSubscriberBackupStored', 'another-account'); });
      expect(list).toHaveBeenCalledTimes(initialRequests);
      fireEvent.press(await page.findByText('Choose a Session Note'));
      fireEvent.press(await page.findByText('Photo journal · 2026-11-28'));
      fireEvent.changeText(page.getByLabelText('Recovery code for upload'), code);
      fireEvent.press(page.getByText('Back up selected note'));
      expect(await page.findByText(/larger than the 12 MiB cloud backup limit.*Local backup & restore/)).toBeTruthy();
      expect(page.getByText('0 B of 5 GB used, including pending uploads')).toBeTruthy();
      fireEvent.press(page.getByText('Retreat notes · 2026-11-28'));
      fireEvent.changeText(page.getByLabelText('Recovery code for upload'), code);
      fireEvent.press(page.getByText('Back up selected note'));
      await page.findByText('2 KB of 5 GB used, including pending uploads');
      expect(upload).toHaveBeenCalledWith(owner, {note, code});
      fireEvent.press(await page.findByText(/ · 2 KB$/));
      fireEvent.changeText(page.getByLabelText('Backup recovery code'), code);
      fireEvent.press(page.getByText('Preview backup'));
      await page.findByText('Backup contents · 1 entry · 1 photo');
      fireEvent.press(page.getByText('Restore as a separate note'));
      await page.findByText('Session Note restored to Moments.');
      expect(mockRestoreCopy).toHaveBeenCalledWith(owner, backup, code, expect.any(Function));
    } finally {
      AppState.currentState = previousState;
      mockStorageUsage.mockReset();
      jest.dontMock('../../services/journalSavedSessionNoteSnapshot');
    }
  });

  it('offers a retry after a failed access check and shows restore-only access on success', async () => {
    mockAccess.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('recovery_only');
    mockDeadline.mockResolvedValueOnce(new Date('2027-03-12T12:00:00Z'));
    const page = render(<JournalCloudScreen />);
    const retry = await page.findByText('Check again');
    expect(page.queryByText('Choose a plan')).toBeNull();
    expect(page.queryByText('View recent backups')).toBeNull();
    fireEvent.press(retry);
    expect(await page.findByText('Recover your cloud backups')).toBeTruthy();
    expect(await page.findByText(/Restore your cloud backups before .*2027/)).toBeTruthy();
    expect(page.getByText('View recent backups')).toBeTruthy();
    expect(page.queryByText('Set up your first phone')).toBeNull();
    expect(page.queryByText('Choose a plan')).toBeNull();
  });

  it('keeps the restore result when an earlier access check finishes later', async () => {
    let finish!: (status: string) => void;
    mockAccess.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    mockVerify.mockResolvedValueOnce('active');
    const page = render(<JournalCloudScreen />);
    expect(page.getByText('Checking your subscription…')).toBeTruthy();
    expect(page.queryByText('Choose a plan')).toBeNull();
    fireEvent.press(page.getByLabelText('Restore purchases'));
    expect(await page.findByText('Journal Cloud Active')).toBeTruthy();
    await act(async () => finish('inactive'));
    expect(page.getByText('Journal Cloud Active')).toBeTruthy();
  });

  it('keeps sandbox restores separate', async () => {
    mockRestore.mockResolvedValue({active: true, sandboxStore: 'APP_STORE'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Restore purchases'));
    expect(await page.findByText('Journal Cloud subscription restored.')).toBeTruthy();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('skips checkout if the signed-in account gained a plan since opening the sheet', async () => {
    mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = true;
    try {
      const page = render(<JournalCloudScreen />);
      fireEvent.press(await page.findByText('View cloud plans'));
      mockStoreReceipt.mockResolvedValueOnce({active: true, billingPeriod: 'monthly', sandboxStore: null});
      mockVerify.mockResolvedValueOnce('active');
      fireEvent.press(await page.findByLabelText('Annual plan, ₱349'));
      fireEvent.press(page.getByLabelText('Get the annual plan'));
      expect(await page.findByText('Journal Cloud Monthly')).toBeTruthy();
      expect(mockPurchase).not.toHaveBeenCalled();
      expect(mockVerify).toHaveBeenCalledWith('owner');
    } finally {
      mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = false;
    }
  });

  it.each(['monthly', 'annual'])('shows the verified %s plan details without checkout', async period => {
    mockStoreReceipt.mockResolvedValueOnce({active: true, billingPeriod: period, sandboxStore: 'APP_STORE',
      expirationDate: '2027-04-12T12:00:00Z', willRenew: false});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View plan details'));
    expect(page.getByText(period === 'monthly' ? 'Monthly · Current plan' : 'Annual · Current plan')).toBeTruthy();
    expect(page.getByText(/Access until/)).toBeTruthy();
    expect(page.queryByText('Choose a plan')).toBeNull();
    fireEvent.press(page.getByText('Hide plan details'));
    expect(page.queryByText(/· Current plan/)).toBeNull();
  });

  it('opens the current plan when the account check finds a subscription on View cloud plans', async () => {
    const page = render(<JournalCloudScreen />);
    const viewPlans = await page.findByText('View cloud plans');
    mockStoreReceipt.mockResolvedValueOnce({active: true, billingPeriod: 'monthly', sandboxStore: 'APP_STORE'});
    fireEvent.press(viewPlans);
    expect(await page.findByText('Journal Cloud Monthly')).toBeTruthy();
    expect(page.getByText('Your current plan')).toBeTruthy();
    expect(page.queryByText('Choose a plan')).toBeNull();
    expect(mockPurchase).not.toHaveBeenCalled();
  });

  it('shows Apple’s annual subscription while the signed-in account has no cloud access', async () => {
    const devicePlan = {active: false, billingPeriod: null, appStorePeriod: 'annual', sandboxStore: null};
    mockStoreReceipt.mockResolvedValueOnce(devicePlan);
    mockRestore.mockResolvedValueOnce(devicePlan);
    mockVerify.mockResolvedValueOnce('inactive');
    const page = render(<JournalCloudScreen />);
    await page.findByText('Journal Cloud Annual');
    expect(page.getByText('App Store subscription')).toBeTruthy();
    expect(page.getByText('Automatic backup')).toBeTruthy();
    expect(page.getByText(/Waiting for account verification/)).toBeTruthy();
    expect(page.getByText(/Last cloud backup · Unavailable/)).toBeTruthy();
    expect(page.queryByRole('switch', {name: 'Automatic backup'})).toBeNull();
    expect(page.getByText('Restore journal entries')).toBeTruthy();
    fireEvent.press(page.getByText('View plan details'));
    expect(page.getByText(/Includes 5 GB of encrypted cloud storage/)).toBeTruthy();
    expect(page.queryByText('No active cloud plan found')).toBeNull();
    expect(page.queryByText('View cloud plans')).toBeNull();
    fireEvent.press(page.getByLabelText('Check backup access'));
    await page.findByText(/couldn’t confirm backup access/);
    expect(page.queryByText('Set up first phone')).toBeNull();
    expect(page.getByText('Contact support')).toBeTruthy();
    expect(mockPurchase).not.toHaveBeenCalled();
  });

  it('stops checkout if Apple reports an existing annual plan during the final check', async () => {
    mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = true;
    try {
      const page = render(<JournalCloudScreen />);
      fireEvent.press(await page.findByText('View cloud plans'));
      fireEvent.press(await page.findByLabelText('Monthly plan, ₱59'));
      mockStoreReceipt.mockResolvedValueOnce({active: false, billingPeriod: null, appStorePeriod: 'annual'});
      fireEvent.press(page.getByLabelText('Get the monthly plan'));
      await page.findByText('Journal Cloud Annual');
      expect(mockPurchase).not.toHaveBeenCalled();
      expect(mockVerify).not.toHaveBeenCalled();
    } finally {
      mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = false;
    }
  });

  it('keeps the account status in view while choosing a new plan', async () => {
    mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = true;
    try {
      const page = render(<JournalCloudScreen />);
      fireEvent.press(await page.findByText('View cloud plans'));
      const annual = await page.findByLabelText('Annual plan, ₱349');
      expect(annual.props.accessibilityState.selected).toBe(false);
      expect(page.getByText('No active cloud plan found')).toBeTruthy();
      expect(page.getByLabelText('Choose a billing period')).toBeDisabled();
      expect(page.getByLabelText('Restore purchases')).toBeEnabled();
    } finally {
      mockSettings.JOURNAL_CLOUD_PRODUCTION_PURCHASE = false;
    }
  });

  it('recognizes cloud access for the signed-in Journal account after a device receipt conflict', async () => {
    mockAuth.mockReturnValue({user: {id: 'owner', email: 'journal@example.org', email_confirmed_at: 'confirmed'}});
    mockRestore.mockRejectedValueOnce({code: '7'});
    mockVerify.mockResolvedValueOnce('active');
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('Restore purchases'));
    expect(await page.findByText('Journal Cloud Active')).toBeTruthy();
    expect(page.getByText('Signed in as journal@example.org')).toBeTruthy();
    expect(page.queryByText('View cloud plans')).toBeNull();
    expect(page.queryByText('Contact support')).toBeNull();
    expect(mockVerify).toHaveBeenCalledWith('owner');
    expect(mockPurchase).not.toHaveBeenCalled();
  });

  it('discards a recovered plan when the Journal account changes during the check', async () => {
    let finish!: (status: string) => void;
    mockVerify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mockRestore.mockRejectedValueOnce({code: '13'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('Restore purchases'));
    await act(async () => {});
    expect(mockVerify).toHaveBeenCalledWith('owner');
    mockBillingOwner.mockReturnValue('new-owner');
    await act(async () => finish('active'));
    expect(page.queryByText('Journal Cloud Active')).toBeNull();
    expect(page.queryByText('Set up first phone')).toBeNull();
    expect(mockConflictOwner).toBeNull();
  });

  it('shows the current account’s monthly sandbox plan after a device receipt conflict', async () => {
    const page = render(<JournalCloudScreen />);
    await page.findByText('View cloud plans');
    mockStoreReceipt.mockResolvedValueOnce({active: true, billingPeriod: 'monthly', sandboxStore: 'APP_STORE'});
    mockRestore.mockRejectedValueOnce({code: '13'});
    fireEvent.press(page.getByText('Restore purchases'));
    expect(await page.findByText('Journal Cloud Monthly')).toBeTruthy();
    expect(page.queryByText('View cloud plans')).toBeNull();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it.each(['7', '13'])('directs a receipt conflict (%s) to the original Journal account', async code => {
    mockRestore.mockRejectedValueOnce({code});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Restore purchases'));
    expect(await page.findByText(/We couldn’t confirm your subscription/)).toBeTruthy();
    expect(mockVerify).toHaveBeenCalledWith('owner');
    expect(mockPurchase).not.toHaveBeenCalled();
    expect(page.getByRole('button', {name: 'Contact support'})).toBeTruthy();
    page.unmount();
    const reopened = render(<JournalCloudScreen />);
    await reopened.findByText('We couldn’t confirm your subscription');
    expect(reopened.queryByText('View cloud plans')).toBeNull();
  });

  it('keeps a server error on the verification retry path', async () => {
    mockVerify.mockRejectedValueOnce({code: '7'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Restore purchases'));
    expect(await page.findByText(/couldn’t verify your subscription/)).toBeTruthy();
    expect(page.queryByText(/We couldn’t confirm your subscription/)).toBeNull();
  });
});

it('clears backup history when the paired owner signs out and hides it from ordinary accounts', async () => {
  const owner = {id: 'test-owner', email: 'test@sifia.app', email_confirmed_at: 'confirmed'};
  const service = {
    confirmPairedPracticeOwner: jest.fn().mockResolvedValue(undefined),
    listPracticeBackups: jest.fn().mockResolvedValue([{snapshotId: 'id', createdAt: '2026-11-29T09:00:00Z'}]),
  };
  jest.doMock('../../dev/prepareSignedPractice', () => service);
  try {
    mockAuth.mockReturnValue({user: owner});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View recent backups'));
    fireEvent.press(await page.findByText(/Latest/));
    fireEvent.changeText(page.getByLabelText('Backup recovery code'), 'test-only');
    expect(service.confirmPairedPracticeOwner).toHaveBeenCalledWith(owner.id);
    for (const user of [null, {id: 'regular', email: 'reader@example.org', email_confirmed_at: 'confirmed'}]) {
      mockAuth.mockReturnValue({user});
      page.rerender(<JournalCloudScreen />);
      expect(page.queryByText('Session Note backup history')).toBeNull();
      expect(page.queryByLabelText('Backup recovery code')).toBeNull();
    }
    mockAuth.mockReturnValue({user: owner});
    page.rerender(<JournalCloudScreen />);
    expect(page.getByText('View recent backups')).toBeTruthy();
    expect(page.queryByText(/Latest/)).toBeNull();
    await act(async () => {});
  } finally {
    mockAuth.mockReturnValue({user: null});
    jest.dontMock('../../dev/prepareSignedPractice');
  }
});


it('offers verified subscribers their backup history during ordinary expiry recovery', async () => {
  mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = true;
  mockAuth.mockReturnValue({user: {id: 'returning-owner', email_confirmed_at: 'confirmed'}});
  mockAccess.mockResolvedValueOnce('recovery_only');
  mockDeadline.mockRejectedValueOnce(new Error('offline'));
  try {
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View recent backups'));
    expect(await page.findByText('No cloud backups have been saved yet.')).toBeTruthy();
    expect(page.getByText(/restore existing backups during the 90-day recovery period/)).toBeTruthy();
    mockAuth.mockReturnValue({user: null});
    page.rerender(<JournalCloudScreen />);
    expect(page.queryByText('Recent cloud backups')).toBeNull();
  } finally {
    mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = false;
    mockAuth.mockReturnValue({user: null});
  }
});

it('previews the selected subscriber backup and clears it on sign out', async () => {
  const backup = {snapshotId: 'test-version', bytes: 1500, createdAt: '2026-11-28T12:00:00Z'};
  jest.requireMock('../../services/journalSubscriberBackupHistory').listSubscriberBackups.mockResolvedValueOnce([backup]);
  mockPreviewBackup.mockResolvedValueOnce({records: 2, photos: 1, recovery: {
    keys: ['copy-key'], ready: 1, matching: 1, conflicts: 0, held: 0, deletions: 0, recoveredSessionNotes: 1,
  }});
  mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = true;
  mockAuth.mockReturnValue({user: {id: 'returning-owner', email_confirmed_at: 'confirmed'}});
  mockAccess.mockResolvedValueOnce('recovery_only');
  try {
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View recent backups'));
    fireEvent.press(await page.findByText(/2 KB/i));
    fireEvent.changeText(page.getByLabelText('Backup recovery code'), 'a'.repeat(64));
    fireEvent.press(page.getByText('Preview backup'));
    expect(await page.findByText('Backup contents · 2 entries · 1 photo')).toBeTruthy();
    expect(page.queryByText('Restore as a separate note')).toBeNull();
    expect(mockPreviewBackup).toHaveBeenCalledWith('returning-owner', backup, 'a'.repeat(64), expect.any(Function));
    expect(page.getByText(/return to their original dates in Moments/)).toBeTruthy();
    expect(page.getByText('Add missing items to this device')).toBeTruthy();
    expect(page.queryByLabelText('Backup recovery code')).toBeNull();
    mockAuth.mockReturnValue({user: null});
    page.rerender(<JournalCloudScreen />);
    expect(page.queryByText(/Backup contents/)).toBeNull();
  } finally {
    mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = false;
    mockAuth.mockReturnValue({user: null});
  }
});

it('restores the older of two subscriber backups only after the user chooses a separate copy', async () => {
  const backup = {snapshotId: 'selected-version', bytes: 1500, createdAt: '2026-11-28T12:00:00Z'};
  const list = jest.requireMock('../../services/journalSubscriberBackupHistory').listSubscriberBackups;
  list.mockResolvedValueOnce([
    {snapshotId: 'newer-version', bytes: 4096, createdAt: '2026-11-29T12:00:00Z'},
    backup,
  ]);
  mockPreviewBackup.mockResolvedValueOnce({records: 1, photos: 1, sessionNote: {title: 'Sunday journal', date: '2026-11-28'}});
  mockRestoreCopy.mockResolvedValueOnce({added: true});
  mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = true;
  mockAuth.mockReturnValue({user: {id: 'returning-owner', email_confirmed_at: 'confirmed'}});
  mockAccess.mockResolvedValueOnce('recovery_only');
  try {
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByText('View recent backups'));
    await page.findByText(/4 KB/i);
    fireEvent.press(page.getByText(/2 KB/i));
    fireEvent.changeText(page.getByLabelText('Backup recovery code'), 'c'.repeat(64));
    fireEvent.press(page.getByText('Preview backup'));
    expect(await page.findByText('Sunday journal')).toBeTruthy();
    expect(mockPreviewBackup).toHaveBeenCalledWith('returning-owner', backup, 'c'.repeat(64), expect.any(Function));
    expect(mockRestoreCopy).not.toHaveBeenCalled();
    const previousCalls = list.mock.calls.length;
    act(() => DeviceEventEmitter.emit('journalSubscriberBackupStored', 'different-owner'));
    expect(list).toHaveBeenCalledTimes(previousCalls);
    list.mockResolvedValueOnce([{snapshotId: 'latest-version', bytes: 8192, createdAt: '2026-11-30T12:00:00Z'}, backup]);
    await act(async () => { DeviceEventEmitter.emit('journalSubscriberBackupStored', 'returning-owner'); });
    expect(page.getByText(/8 KB/i)).toBeTruthy();
    expect(page.getByText('Sunday journal')).toBeTruthy();
    fireEvent.press(page.getByText('Restore as a separate note'));
    expect(await page.findByText('Session Note restored to Moments.')).toBeTruthy();
    expect(mockRestoreCopy).toHaveBeenCalledWith('returning-owner', backup, 'c'.repeat(64), expect.any(Function));
    expect(page.queryByText('Restore as a separate note')).toBeNull();
    page.unmount();
    mockAccess.mockResolvedValueOnce('recovery_only');
    list.mockResolvedValueOnce([backup]);
    mockPreviewBackup.mockResolvedValueOnce({records: 1, photos: 1, sessionNote: {title: 'Sunday journal', date: '2026-11-28'}});
    mockRestoreCopy.mockResolvedValueOnce({added: false, localConflict: true});
    const reopened = render(<JournalCloudScreen />);
    fireEvent.press(await reopened.findByText('View recent backups'));
    fireEvent.press(await reopened.findByText(/2 KB/i));
    fireEvent.changeText(reopened.getByLabelText('Backup recovery code'), 'c'.repeat(64));
    fireEvent.press(reopened.getByText('Preview backup'));
    fireEvent.press(await reopened.findByText('Restore as a separate note'));
    await reopened.findByText('The copy on this phone differs from the backup. Journal kept your local changes.');
    expect(reopened.queryByText('Restore as a separate note')).toBeNull();
  } finally {
    mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = false;
    mockAuth.mockReturnValue({user: null});
  }
});
