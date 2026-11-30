import React from 'react';
import {AppState, DeviceEventEmitter, Platform} from 'react-native';
import {act, fireEvent, render} from '@testing-library/react-native';
import JournalCloudScreen from '../JournalCloudScreen';

const mockSettings = {JOURNAL_CLOUD_STORE_TEST: false, JOURNAL_CLOUD_PRODUCTION_RESTORE: false};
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
jest.mock('../../services/journalSubscriberBackupUpload', () => ({uploadSubscriberBackup: jest.fn()}));
jest.mock('../../services/journalSubscriberEnrollment', () => ({hasConfirmedSubscriberEnrollment: jest.fn(async () => false), startSubscriberEnrollment: jest.fn(), confirmSubscriberEnrollment: jest.fn(), recoverSubscriberEnrollment: jest.fn()}));
const mockPurchase = jest.fn();
const mockRestore = jest.fn();
const mockBillingOwner = jest.fn();
jest.mock('../../config/environment', () => ({get ENV() { return mockSettings; }}));

jest.mock('../../components/common/ThemedText', () => require('react-native').Text);
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({goBack: jest.fn()}), useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb])}));
const mockAuth = jest.fn((): {user: {id: string; email?: string; email_confirmed_at?: string} | null} => ({user: null}));
jest.mock('../../context/IndustryStandardAuthContext', () => ({useAuth: () => mockAuth()}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('../../services/journalCloudBillingService', () => ({
  journalCloudBillingService: {getCurrentOfferingSnapshot: async () => ({}), purchasePlan: (...args: unknown[]) => mockPurchase(...args), restorePurchases: () => mockRestore(), getAuthenticatedUserId: () => mockBillingOwner()},
  validateJournalCloudOffering: () => [],
  toJournalCloudPlanSnapshots: () => [
    {productIdentifier: 'monthly', billingPeriod: 'monthly', localizedPrice: '₱59'},
    {productIdentifier: 'annual', billingPeriod: 'annual', localizedPrice: '₱349'},
  ],
}));

it('shows optional cloud plans to a signed-out journal owner and keeps preview checkout disabled for both periods', async () => {
  const page = render(<JournalCloudScreen />);
  expect(await page.findByLabelText('Continue with annual, not yet available')).toBeDisabled();
  expect(page.getByText(/one-time app purchase includes journaling on this device/)).toBeTruthy();
  expect(page.getByText(/you can create an account here/)).toBeTruthy();
  fireEvent.press(page.getByLabelText(/Monthly plan/));
  expect(page.getByLabelText('Continue with monthly, not yet available')).toBeDisabled();
  expect(page.getByLabelText('Restore purchases, not yet available')).toBeDisabled();
});

it('keeps checkout and restore in preview for a signed-in Journal account', async () => {
  mockAuth.mockReturnValue({user: {id: 'preview-test'}});
  try {
    const page = render(<JournalCloudScreen />);
    expect(await page.findByLabelText('Continue with annual, not yet available')).toBeDisabled();
    expect(page.getByText('Your Journal account')).toBeTruthy();
    fireEvent.press(page.getByLabelText(/Monthly plan/));
    expect(page.getByLabelText('Continue with monthly, not yet available')).toBeDisabled();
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
    expect(await page.findByLabelText('Continue with annual, not yet available')).toBeDisabled();
    expect(page.getByLabelText('Restore purchases, not yet available')).toBeDisabled();
  });

  it('disables the QA account in a regular release', async () => {
    mockSettings.JOURNAL_CLOUD_STORE_TEST = false;
    const page = render(<JournalCloudScreen />);
    expect(await page.findByLabelText('Continue with annual, not yet available')).toBeDisabled();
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
      ['linked receipt', /Sign in to the Journal account you used to subscribe/],
      ['inactive', /no active Journal Cloud/],
      ['unexpected entitlement', /Check receipt ownership/],
    ] as const)('reports %s without requesting production access', async (result, message) => {
      if (result === 'linked receipt') {
        mockRestore.mockRejectedValueOnce({code: '13'});
      } else {
        mockRestore.mockResolvedValueOnce({active: result !== 'inactive', sandboxStore: 'PLAY_STORE'});
      }
      const page = render(<JournalCloudScreen />);
      expect(await page.findByLabelText('Continue with annual, not yet available')).toBeDisabled();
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
    fireEvent.press(await page.findByLabelText(/Monthly plan/));
    fireEvent.press(page.getByLabelText('Continue with monthly'));
    fireEvent.press(page.getByLabelText('Continue with monthly'));
    expect(mockPurchase.mock.calls).toEqual([['monthly']]);
    await act(async () => finish());
    expect(page.getByText('Sandbox purchase confirmed.')).toBeTruthy();
    fireEvent.press(page.getByLabelText('Restore purchases'));
    expect(await page.findByText('Sandbox subscription restored. The server confirmed production cloud access is off.')).toBeTruthy();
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
      await page.findByLabelText('Continue with annual');
      fireEvent.press(page.getByLabelText('Restore purchases'));
      expect(await page.findByText('Sandbox subscription restored. The server confirmed production cloud access is off.')).toBeTruthy();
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
    expect(page.getByLabelText('Restore purchases')).toBeEnabled();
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
    expect(page.getByLabelText('Restore purchases')).toBeEnabled();
  });

  it('offers restore when Play reports a cancelled sheet after checkout', async () => {
    mockPurchase.mockRejectedValue({userCancelled: true});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Continue with annual'));
    expect(await page.findByText(/If the store confirmed payment/)).toBeTruthy();
    expect(page.getByLabelText('Restore purchases')).toBeEnabled();
  });

  it('directs the tester to the original account if checkout reports a linked receipt', async () => {
    mockPurchase.mockRejectedValueOnce({code: '13'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Continue with annual'));
    expect(await page.findByText(/Sign in to the Journal account you used to subscribe/)).toBeTruthy();
    expect(mockPurchase).toHaveBeenCalledTimes(1);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('requires matching billing identity before opening a store sheet', async () => {
    mockBillingOwner.mockReturnValue('another-user');
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Continue with annual'));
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
    await page.findByLabelText('Continue with annual');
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
  it.each([
    ['inactive', 'No active Journal Cloud subscription was verified for this account.'],
    ['active', 'Journal Cloud subscription restored.'],
    ['recovery_only', 'Your subscription has ended. Your existing backups are within the 90-day recovery period.'],
    ['retry_later', 'A subscription check is already in progress. Try again in a minute.'],
  ])('shows the server result for %s', async (status, message) => {
    mockVerify.mockResolvedValue(status);
    const page = render(<JournalCloudScreen />);
    expect(await page.findByLabelText('Continue with annual, not yet available')).toBeDisabled();
    fireEvent.press(page.getByLabelText('Restore purchases'));
    expect(await page.findByText(message)).toBeTruthy();
    expect(mockVerify).toHaveBeenCalledWith('owner');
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
      fireEvent.changeText(page.getByLabelText('Backup recovery code'), code);
      fireEvent.press(page.getByText('Preview backup'));
      await page.findByText('Backup contents · 1 entry · 1 photo');
      fireEvent.press(page.getByText('Restore as a separate note'));
      await page.findByText('Recovered copy saved to your journal.');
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
    jest.requireMock('../../services/journalSubscriberBackupHistory').listSubscriberBackups
      .mockResolvedValueOnce([]).mockImplementationOnce(async () => stored ? [backup] : []);
    mockPreviewBackup.mockResolvedValueOnce({records: 1, photos: 1, sessionNote: {title: note.title, date: note.selected_date}});
    mockRestoreCopy.mockResolvedValueOnce({added: true});
    const previousState = AppState.currentState;
    AppState.currentState = 'active';
    try {
      const page = render(<JournalCloudScreen />);
      await page.findByText('0 B of 5 GB used, including pending uploads');
      fireEvent.press(page.getByText('View recent backups'));
      await page.findByText('No cloud backups have been saved yet.');
      fireEvent.press(await page.findByText('Choose a Session Note'));
      fireEvent.press(await page.findByText('Photo journal · 2026-11-28'));
      fireEvent.changeText(page.getByLabelText('Recovery code for upload'), code);
      fireEvent.press(page.getByText('Back up selected note'));
      expect(await page.findByText(/larger than the 2 MiB cloud backup limit.*Save encrypted backup/)).toBeTruthy();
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
      await page.findByText('Recovered copy saved to your journal.');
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
    expect(await page.findByText('This receipt is for a store test.')).toBeTruthy();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it.each(['7', '13'])('directs a receipt conflict (%s) to the original Journal account', async code => {
    mockRestore.mockRejectedValueOnce({code});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Restore purchases'));
    expect(await page.findByText(/Sign in to the Journal account you used to subscribe/)).toBeTruthy();
    expect(mockVerify).not.toHaveBeenCalled();
    expect(mockPurchase).not.toHaveBeenCalled();
  });

  it('keeps a server error on the verification retry path', async () => {
    mockVerify.mockRejectedValueOnce({code: '7'});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Restore purchases'));
    expect(await page.findByText(/couldn’t verify your subscription/)).toBeTruthy();
    expect(page.queryByText(/Sign in to the Journal account you used to subscribe/)).toBeNull();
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
  mockPreviewBackup.mockResolvedValueOnce({records: 2, photos: 1});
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
    expect(mockPreviewBackup).toHaveBeenCalledWith('returning-owner', backup, 'a'.repeat(64));
    expect(page.getByLabelText('Backup recovery code').props.value).toBe('');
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
    expect(mockPreviewBackup).toHaveBeenCalledWith('returning-owner', backup, 'c'.repeat(64));
    expect(mockRestoreCopy).not.toHaveBeenCalled();
    const previousCalls = list.mock.calls.length;
    act(() => DeviceEventEmitter.emit('journalSubscriberBackupStored', 'different-owner'));
    expect(list).toHaveBeenCalledTimes(previousCalls);
    list.mockResolvedValueOnce([{snapshotId: 'latest-version', bytes: 8192, createdAt: '2026-11-30T12:00:00Z'}, backup]);
    await act(async () => { DeviceEventEmitter.emit('journalSubscriberBackupStored', 'returning-owner'); });
    expect(page.getByText(/8 KB/i)).toBeTruthy();
    expect(page.getByText('Sunday journal')).toBeTruthy();
    fireEvent.press(page.getByText('Restore as a separate note'));
    expect(await page.findByText('Recovered copy saved to your journal.')).toBeTruthy();
    expect(mockRestoreCopy).toHaveBeenCalledWith('returning-owner', backup, 'c'.repeat(64), expect.any(Function));
    expect(page.queryByText('Restore as a separate note')).toBeNull();
  } finally {
    mockSettings.JOURNAL_CLOUD_PRODUCTION_RESTORE = false;
    mockAuth.mockReturnValue({user: null});
  }
});
