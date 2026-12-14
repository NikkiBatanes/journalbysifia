import React from 'react';
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import EmailRegisterScreen from '../EmailRegisterScreen';
import {JOURNAL_ONBOARDING_SETUP_KEY} from '../../services/journalOnboardingState';
import {journalIdentityFields, readJournalLocalProfile} from '../../storage/journalLocalProfile';

const mockSignUp = jest.fn();
jest.mock('../../context/IndustryStandardAuthContext', () => ({
  useAuth: () => ({signUp: mockSignUp, loading: false}),
}));
jest.mock('../../components/common/ThemedText', () => require('react-native').Text);
jest.mock('../../components/common/ThemedTextInput', () => require('react-native').TextInput);
jest.mock('../../components/ErrorBoundary/withErrorBoundary', () => ({withErrorBoundary: (screen: unknown) => screen}));
jest.mock('lottie-react-native', () => 'LottieView');
jest.mock('../../utils/haptics', () => ({triggerLightHaptic: jest.fn(), triggerErrorHaptic: jest.fn()}));

const setup = {firstName: 'Robin', lastName: 'Young', birthDate: '1990-01-09'};

it('registers with email and password after onboarding and sends only the saved names as profile data', async () => {
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => key === JOURNAL_ONBOARDING_SETUP_KEY ? JSON.stringify(setup) : null);
  mockSignUp.mockResolvedValue({error: null, needsEmailConfirmation: true});
  const navigation = {replace: jest.fn()};
  const form = render(<EmailRegisterScreen navigation={navigation} />);
  await act(async () => {});
  expect(form.queryByPlaceholderText('First Name')).toBeNull();
  expect(form.queryByPlaceholderText('Last Name')).toBeNull();
  fireEvent.changeText(form.getByPlaceholderText('Email'), 'reader@example.org');
  fireEvent.changeText(form.getByPlaceholderText('Password'), 'example-password');
  fireEvent.press(form.getAllByText('Create an Account').pop()!);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('EmailLogin', {confirmationEmail: 'reader@example.org'}));
  expect(mockSignUp).toHaveBeenCalledWith('reader@example.org', 'example-password', {firstName: 'Robin', lastName: 'Young'});
});

it('keeps a locally edited Journal name and onboarding birthday when the account has a different name', async () => {
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => key === JOURNAL_ONBOARDING_SETUP_KEY
    ? JSON.stringify(setup)
    : JSON.stringify({first_name: 'Rob', avatar_url: 'local-avatar'}));
  const account = {first_name: 'Other', full_name: 'Other Name', avatar_url: 'account-avatar'};
  expect({...account, ...journalIdentityFields(await readJournalLocalProfile())}).toMatchObject({
    first_name: 'Rob', last_name: 'Young', full_name: 'Rob Young', birth_date: setup.birthDate, avatar_url: 'account-avatar',
  });
});
