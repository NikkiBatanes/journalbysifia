import React from 'react';
import {fireEvent, render} from '@testing-library/react-native';
import JournalCloudScreen from '../JournalCloudScreen';

jest.mock('../../components/common/ThemedText', () => require('react-native').Text);
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({goBack: jest.fn()})}));
const mockAuth = jest.fn((): {user: {id: string} | null} => ({user: null}));
jest.mock('../../context/IndustryStandardAuthContext', () => ({useAuth: () => mockAuth()}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('../../services/journalCloudBillingService', () => ({
  journalCloudBillingService: {getCurrentOfferingSnapshot: async () => ({})},
  validateJournalCloudOffering: () => [],
  toJournalCloudPlanSnapshots: () => [
    {billingPeriod: 'monthly', localizedPrice: '₱59'},
    {billingPeriod: 'annual', localizedPrice: '₱349'},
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
