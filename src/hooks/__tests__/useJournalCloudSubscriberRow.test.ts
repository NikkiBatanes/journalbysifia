import {AppState, type AppStateStatus, DeviceEventEmitter} from 'react-native';
import {act, renderHook, waitFor} from '@testing-library/react-native';
import {useJournalCloudAccountRow, useSubscriberStorageLabel} from '../useJournalCloudAccess';

const mockAccess = jest.fn();
const mockUsage = jest.fn();
let mockFocused = true;
jest.mock('../../services/journalCloudEntitlementService', () => ({
  readJournalCloudBackupAccess: (owner: string) => mockAccess(owner),
  readSubscriberStorageUsage: (owner: string) => mockUsage(owner),
}));
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void) => require('react').useEffect(() => mockFocused ? effect() : undefined, [effect, mockFocused]),
}));
beforeEach(() => {
  mockFocused = true;
  jest.resetAllMocks();
});

it.each([[335544320, '320 MB'], [0, '0 B']])('shows the server quota for %i bytes', async (allocated, label) => {
  mockAccess.mockResolvedValue('active');
  mockUsage.mockResolvedValue({allocated, limit: 5368709120});
  const page = renderHook(() => useJournalCloudAccountRow('owner'));
  await waitFor(() => expect(page.result.current).toEqual({
    title: 'Journal Cloud Active', subtitle: label + ' of 5 GB used, including pending uploads',
  }));
});

it('discards a delayed storage result after an account switch', async () => {
  let finish!: (usage: {allocated: number; limit: number}) => void;
  mockAccess.mockResolvedValueOnce('active').mockResolvedValueOnce('recovery_only');
  mockUsage.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
  const page = renderHook(({owner}: {owner: string}) => useJournalCloudAccountRow(owner), {initialProps: {owner: 'first'}});
  await waitFor(() => expect(mockUsage).toHaveBeenCalledWith('first'));
  page.rerender({owner: 'second'});
  await act(async () => finish({allocated: 123, limit: 5368709120}));
  expect(page.result.current.title).toBe('Recover cloud backups');
  expect(page.result.current.subtitle).not.toContain('123');
  expect(mockUsage).toHaveBeenCalledTimes(1);
});

it('keeps active access visible when the usage service is unavailable', async () => {
  mockAccess.mockResolvedValue('active');
  mockUsage.mockRejectedValue(new Error('offline'));
  const page = renderHook(() => useJournalCloudAccountRow('owner'));
  await waitFor(() => expect(page.result.current.subtitle).toBe('Manage your cloud backups'));
  expect(page.result.current.title).toBe('Journal Cloud Active');
});

it('keeps the latest quota when a confirmed upload overtakes the initial read', async () => {
  let finish!: (usage: {allocated: number; limit: number}) => void;
  mockAccess.mockResolvedValue('active');
  mockUsage.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}));
  mockUsage.mockResolvedValueOnce({allocated: 4096, limit: 5368709120});
  const page = renderHook(() => useJournalCloudAccountRow('owner'));
  await waitFor(() => expect(mockUsage).toHaveBeenCalledTimes(1));
  act(() => DeviceEventEmitter.emit('journalSubscriberBackupStored', 'other'));
  expect(mockUsage).toHaveBeenCalledTimes(1);
  await act(async () => { DeviceEventEmitter.emit('journalSubscriberBackupStored', 'owner'); });
  await act(async () => finish({allocated: 0, limit: 5368709120}));
  expect(page.result.current.subtitle).toBe('4 KB of 5 GB used, including pending uploads');
});

it('reads the current quota when returning after a backup on another screen', async () => {
  const limit = 5368709120;
  mockUsage.mockResolvedValueOnce({allocated: 0, limit}).mockResolvedValueOnce({allocated: 1024, limit});
  const page = renderHook(() => useSubscriberStorageLabel('owner'));
  await waitFor(() => expect(page.result.current).toContain('0 B of 5 GB'));
  mockFocused = false;
  page.rerender({});
  act(() => DeviceEventEmitter.emit('journalSubscriberBackupStored', 'owner'));
  expect(mockUsage).toHaveBeenCalledTimes(1);
  mockFocused = true;
  page.rerender({});
  await waitFor(() => expect(page.result.current).toContain('1 KB of 5 GB'));
});

it('rechecks a focused account on foreground and preserves its view until the server responds', async () => {
  const initialState = AppState.currentState;
  AppState.currentState = 'active';
  let change!: (state: AppStateStatus) => void;
  const remove = jest.fn();
  const listener = jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, callback) => {
    change = callback as typeof change;
    return {remove};
  });
  try {
    let finish!: (status: string) => void;
    mockAccess.mockResolvedValueOnce('active').mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    mockUsage.mockResolvedValue({allocated: 10, limit: 5368709120});
    const page = renderHook(() => useJournalCloudAccountRow('owner'));
    await waitFor(() => expect(page.result.current.title).toBe('Journal Cloud Active'));
    act(() => { change('background'); change('active'); change('active'); });
    expect(mockAccess).toHaveBeenCalledTimes(2);
    expect(page.result.current.title).toBe('Journal Cloud Active');
    await act(async () => finish('recovery_only'));
    expect(page.result.current.title).toBe('Recover cloud backups');
    page.unmount();
    expect(remove).toHaveBeenCalled();
  } finally {
    listener.mockRestore();
    AppState.currentState = initialState;
  }
});
