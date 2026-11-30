import React from 'react';
import {AppState} from 'react-native';
import {act, fireEvent, render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import LocalBackupReminder from '../LocalBackupReminder';
import LocalBackupReminderPreference from '../../journal/LocalBackupReminderPreference';
import {lastExportKey, weeklyReminderKey} from '../../../services/localBackupReminder';

const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({navigate: mockNavigate}),
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
}));
jest.mock('../../common/ThemedText', () => require('react-native').Text);
jest.mock('../../../theme/ThemeContext', () => ({useTheme: () => ({colors: {text: 'black'}})}));
const storage = new Map<string, string>();
const day = 86400000;
const initialState = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-11-30T10:30:00Z'));
  storage.clear();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => storage.get(key) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {storage.set(key, value);});
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async key => {storage.delete(key);});
});
afterEach(() => {
  AppState.currentState = initialState;
  jest.useRealTimers();
});

it('requires opt-in, opens local backup when due and starts the week again after a save', async () => {
  const first = render(<LocalBackupReminder />);
  await act(async () => {});
  expect(first.queryByRole('button')).toBeNull();
  first.unmount();

  const settings = render(<LocalBackupReminderPreference />);
  await act(async () => {});
  await act(async () => fireEvent(settings.getByLabelText('Weekly backup reminder on Today'), 'valueChange', true));
  expect(storage.get(weeklyReminderKey)).toBe(new Date().toISOString());
  settings.unmount();

  jest.setSystemTime(Date.now() + 6 * day);
  const today = render(<LocalBackupReminder />);
  await act(async () => {});
  expect(today.queryByRole('button')).toBeNull();
  await act(async () => {jest.advanceTimersByTime(day);});
  fireEvent.press(today.getByRole('button'));
  expect(mockNavigate).toHaveBeenCalledWith('More', {openLocalBackup: true});
  today.unmount();

  storage.set(lastExportKey, new Date().toISOString());
  const reopened = render(<LocalBackupReminder />);
  await act(async () => {});
  expect(reopened.queryByRole('button')).toBeNull();
});

it('turning reminders off suppresses an overdue reminder without clearing the export date', async () => {
  const old = new Date(Date.now() - 8 * day).toISOString();
  storage.set(weeklyReminderKey, old);
  storage.set(lastExportKey, old);
  const settings = render(<LocalBackupReminderPreference />);
  await act(async () => {});
  await act(async () => fireEvent(settings.getByLabelText('Weekly backup reminder on Today'), 'valueChange', false));
  expect(storage.has(weeklyReminderKey)).toBe(false);
  expect(storage.get(lastExportKey)).toBe(old);
  settings.unmount();
  const today = render(<LocalBackupReminder />);
  await act(async () => {});
  expect(today.queryByRole('button')).toBeNull();
});
