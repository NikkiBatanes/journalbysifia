import React from 'react';
import {act, fireEvent, render} from '@testing-library/react-native';
import {DeviceEventEmitter} from 'react-native';
import SubscriberNoteUpload from '../SubscriberNoteUpload';
import {countPendingSubscriberBackups, uploadSubscriberBackup} from '../../../services/journalSubscriberBackupUpload';
jest.mock('../../common/ThemedText', () => require('react-native').Text);
const mockEnable = jest.fn();
const mockDisable = jest.fn();
jest.mock('../../../services/journalSubscriberAutomaticBackup', () => ({enableSubscriberAutomatic: (...args: unknown[]) => mockEnable(...args), disableSubscriberAutomatic: (...args: unknown[]) => mockDisable(...args), subscriberAutomaticStatus: async () => ({enabled: false, issue: null})}));
jest.mock('../../../services/journalSubscriberBackupUpload', () => ({uploadSubscriberBackup: jest.fn(), countPendingSubscriberBackups: jest.fn(), pendingSubscriberQuotaBlocked: async () => false}));
jest.mock('../../../services/journalSavedSessionNoteSnapshot', () => ({
  prepareSubscriberJournal: async () => ({entrySections: [['Session Notes', 1]], fileOnlySections: []}),
  listSavedSessionNotes: async () => [{title: 'Meeting notes', selected_date: '2026-11-30', id: 'local-1'}],
}));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(countPendingSubscriberBackups).mockResolvedValue(0);
});

it('requires a selection and saved code, then displays confirmation from the upload service', async () => {
  jest.mocked(uploadSubscriberBackup).mockResolvedValue('stored');
  const screen = render(<SubscriberNoteUpload owner="owner" />);
  fireEvent.press(screen.getByText('Choose a Session Note'));
  fireEvent.press(await screen.findByText('Meeting notes · 2026-11-30'));
  fireEvent.press(screen.getByText('Back up selected note'));
  expect(uploadSubscriberBackup).not.toHaveBeenCalled();
  const code = 'ac'.repeat(32);
  fireEvent.changeText(screen.getByLabelText('Recovery code for upload'), code);
  fireEvent.press(screen.getByText('Back up selected note'));
  await screen.findByText(/Session Note backed up/);
  expect(uploadSubscriberBackup).toHaveBeenCalledWith('owner', {
    note: {title: 'Meeting notes', selected_date: '2026-11-30', id: 'local-1'}, code,
  });
});

it('explains when a selected note is queued and permits another selection', async () => {
  jest.mocked(uploadSubscriberBackup).mockImplementation(async owner => {
    jest.mocked(countPendingSubscriberBackups).mockResolvedValue(1);
    DeviceEventEmitter.emit('journalSubscriberBackupQueued', owner);
    return 'queued';
  });
  const screen = render(<SubscriberNoteUpload owner="owner" />);
  fireEvent.press(screen.getByText('Choose a Session Note'));
  fireEvent.press(await screen.findByText('Meeting notes · 2026-11-30'));
  fireEvent.changeText(screen.getByLabelText('Recovery code for upload'), 'ac'.repeat(32));
  fireEvent.press(screen.getByText('Back up selected note'));
  await screen.findByText(/1 backup is waiting for cloud confirmation/);
  expect(screen.queryByText(/Session Note backed up/)).toBeNull();
  expect(screen.getByText('Choose a Session Note')).toBeTruthy();
});

it('shows the persisted count on reopen and refreshes only for this account', async () => {
  const count = jest.mocked(countPendingSubscriberBackups);
  count.mockResolvedValue(2);
  const screen = render(<SubscriberNoteUpload owner="owner" />);
  await screen.findByText(/2 backups are waiting/);
  const reads = count.mock.calls.length;
  act(() => DeviceEventEmitter.emit('journalSubscriberBackupStored', 'other-owner'));
  expect(count).toHaveBeenCalledTimes(reads);
  count.mockResolvedValue(0);
  act(() => DeviceEventEmitter.emit('journalSubscriberBackupStored', 'owner'));
  await screen.findByText(/No backups are waiting/);
  expect(uploadSubscriberBackup).not.toHaveBeenCalled();
});

it('clears a failed retry notice when the last pending backup is confirmed', async () => {
  jest.mocked(countPendingSubscriberBackups).mockResolvedValue(1);
  jest.mocked(uploadSubscriberBackup).mockRejectedValueOnce(new Error('offline'));
  const screen = render(<SubscriberNoteUpload owner="owner" />);
  await screen.findByText(/1 backup is waiting/);
  fireEvent.press(screen.getByText('Retry pending backup'));
  await screen.findByText(/Couldn’t confirm pending backups/);
  jest.mocked(countPendingSubscriberBackups).mockResolvedValue(0);
  act(() => DeviceEventEmitter.emit('journalSubscriberBackupStored', 'owner'));
  await screen.findByText(/No backups are waiting/);
  expect(screen.queryByText(/Couldn’t confirm pending backups/)).toBeNull();
});

it('keeps an unavailable count distinct from an empty queue and discards an older read', async () => {
  let finish!: (value: number) => void;
  const count = jest.mocked(countPendingSubscriberBackups);
  count.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const screen = render(<SubscriberNoteUpload owner="owner" />);
  count.mockRejectedValueOnce(new Error('Storage unavailable'));
  act(() => DeviceEventEmitter.emit('journalSubscriberBackupStored', 'owner'));
  await screen.findByText(/Couldn’t check pending backups/);
  await act(async () => finish(0));
  expect(screen.queryByText(/No backups are waiting/)).toBeNull();
});

it('sets up automatic backup directly from its switch and requires confirmation before enabling', async () => {
  const screen = render(<SubscriberNoteUpload owner="owner" />);
  await screen.findByText('Off for this phone');
  const toggle = () => screen.getByLabelText('Automatic backup');
  fireEvent(toggle(), 'valueChange', true);
  expect(await screen.findByText('Turn on automatic backup')).toBeDisabled();
  fireEvent.press(screen.getByText('Cancel'));
  expect(mockEnable).not.toHaveBeenCalled();
  fireEvent(toggle(), 'valueChange', true);
  const code = 'ab'.repeat(32);
  fireEvent.changeText(await screen.findByLabelText('Recovery code for upload'), code);
  fireEvent.press(screen.getByText('Turn on automatic backup'));
  await screen.findByText('On for this phone');
  expect(mockEnable).toHaveBeenCalledWith('owner', code);
  fireEvent(toggle(), 'valueChange', false);
  await screen.findByText('Off for this phone');
  expect(mockDisable).toHaveBeenCalledWith('owner');
});
