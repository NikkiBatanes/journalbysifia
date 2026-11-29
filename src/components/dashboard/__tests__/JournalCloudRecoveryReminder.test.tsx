import React from 'react';
import {AppState, type AppStateStatus} from 'react-native';
import {act, fireEvent, render} from '@testing-library/react-native';
import JournalCloudRecoveryReminder from '../JournalCloudRecoveryReminder';

const mockDeadline = jest.fn();
const mockNavigate = jest.fn();
let mockFocused = true;
let changeState: (state: AppStateStatus) => void;
jest.mock('../../../services/journalCloudEntitlementService', () => ({
  readSubscriberRecoveryDeadline: (owner: string) => mockDeadline(owner),
}));
jest.mock('../../common/ThemedText', () => require('react-native').Text);
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({navigate: mockNavigate}),
  useFocusEffect: (effect: () => void) => require('react').useEffect(
    () => mockFocused ? effect() : undefined, [effect, mockFocused]),
}));
const originalAppState = AppState.currentState;
const day = 86400000;
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  AppState.currentState = 'active';
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-11-30T12:00:00Z'));
  mockDeadline.mockReset();
  mockFocused = true;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, handler) => {
    changeState = handler;
    return {remove: jest.fn()};
  });
});
afterEach(() => {
  AppState.currentState = originalAppState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('opens cloud history from Today during the final week and hides at the cutoff', async () => {
  const deadline = new Date(Date.now() + 8 * day);
  mockDeadline.mockResolvedValue(deadline);
  const view = render(<JournalCloudRecoveryReminder owner="first" />);
  await flush();
  expect(view.queryByRole('button')).toBeNull();
  await act(async () => { jest.advanceTimersByTime(day); });
  expect(mockDeadline).toHaveBeenCalledTimes(2);
  expect(view.getByText(/Restore your cloud backups before/)).toBeTruthy();
  fireEvent.press(view.getByRole('button'));
  expect(mockNavigate).toHaveBeenCalledWith('JournalCloud');
  act(() => { jest.advanceTimersByTime(7 * day); });
  expect(view.queryByRole('button')).toBeNull();
});

it('rechecks after backgrounding and removes the reminder following renewal', async () => {
  mockDeadline.mockResolvedValueOnce(new Date(Date.now() + day)).mockResolvedValueOnce(null);
  const view = render(<JournalCloudRecoveryReminder owner="first" />);
  await flush();
  expect(view.getByRole('button')).toBeTruthy();
  act(() => changeState('background'));
  expect(view.queryByRole('button')).toBeNull();
  await act(async () => changeState('active'));
  expect(mockDeadline).toHaveBeenCalledTimes(2);
  expect(view.queryByRole('button')).toBeNull();
});

it('ignores a delayed result after switching accounts and an unavailable deadline', async () => {
  let finish!: (date: Date) => void;
  mockDeadline.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}))
    .mockRejectedValueOnce(new Error('offline'));
  const view = render(<JournalCloudRecoveryReminder owner="first" />);
  view.rerender(<JournalCloudRecoveryReminder owner="second" />);
  await act(async () => finish(new Date(Date.now() + day)));
  expect(mockDeadline).toHaveBeenLastCalledWith('second');
  expect(view.queryByRole('button')).toBeNull();
});

it('clears the deadline timer on blur and rejects an already expired date on refocus', async () => {
  mockDeadline.mockResolvedValueOnce(new Date(Date.now() + 8 * day)).mockResolvedValueOnce(new Date(Date.now()));
  const view = render(<JournalCloudRecoveryReminder owner="first" />);
  await flush();
  mockFocused = false;
  view.rerender(<JournalCloudRecoveryReminder owner="first" />);
  await act(async () => { jest.advanceTimersByTime(day); });
  expect(mockDeadline).toHaveBeenCalledTimes(1);
  mockFocused = true;
  view.rerender(<JournalCloudRecoveryReminder owner="first" />);
  await flush();
  expect(mockDeadline).toHaveBeenCalledTimes(2);
  expect(view.queryByRole('button')).toBeNull();
});
