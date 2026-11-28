import React from 'react';
import {Platform} from 'react-native';
import {act, fireEvent, render} from '@testing-library/react-native';
import JournalCloudScreen from '../JournalCloudScreen';

const mockSettings = {JOURNAL_CLOUD_STORE_TEST: false};
const mockPurchase = jest.fn();
const mockRestore = jest.fn();
const mockBillingOwner = jest.fn();
jest.mock('../../config/environment', () => ({get ENV() { return mockSettings; }}));

jest.mock('../../components/common/ThemedText', () => require('react-native').Text);
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({goBack: jest.fn()})}));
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
    expect(await page.findByText('Sandbox subscription restored.')).toBeTruthy();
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
      expect(await page.findByText('Sandbox subscription restored.')).toBeTruthy();
    } finally {
      select.mockRestore();
      Platform.OS = previousOS;
    }
  });

  it('offers restore when Play reports a cancelled sheet after checkout', async () => {
    mockPurchase.mockRejectedValue({userCancelled: true});
    const page = render(<JournalCloudScreen />);
    fireEvent.press(await page.findByLabelText('Continue with annual'));
    expect(await page.findByText(/If the store confirmed payment/)).toBeTruthy();
    expect(page.getByLabelText('Restore purchases')).toBeEnabled();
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
  });
});
