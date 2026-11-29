import {act, renderHook, waitFor} from '@testing-library/react-native';
import {useJournalCloudAccountRow} from '../useJournalCloudAccess';

const mockAccess = jest.fn();
const mockUsage = jest.fn();
jest.mock('../../services/journalCloudEntitlementService', () => ({
  readJournalCloudBackupAccess: (owner: string) => mockAccess(owner),
  readSubscriberStorageUsage: (owner: string) => mockUsage(owner),
}));
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
}));
beforeEach(() => jest.resetAllMocks());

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
