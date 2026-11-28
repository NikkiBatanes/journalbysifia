import React from 'react';
import {fireEvent, render, screen} from '@testing-library/react-native';
import PracticeVaultRecovery, {importPracticeEntry, reopenPracticeEntry, verifyPracticeVault} from '../PracticeVaultRecovery';

const mockBackup = jest.fn();
const mockResume = jest.fn();
const mockHistory = jest.fn();
const mockSelectedRestore = jest.fn();
const mockCloudCreate = jest.fn();
const mockCloudSave = jest.fn();
const mockCloudRecover = jest.fn();
jest.mock('../prepareSignedPractice', () => ({
  uploadVaultPracticePhoto: (...args: unknown[]) => mockBackup(...args),
  resumeFirstPhonePracticeUpload: () => mockResume(),
  listPracticeBackups: (...args: unknown[]) => mockHistory(...args),
  recoverVaultPracticePhoto: (...args: unknown[]) => mockSelectedRestore(...args),
  createHostedPracticeVault: (...args: unknown[]) => mockCloudCreate(...args),
  saveHostedPracticeVault: (...args: unknown[]) => mockCloudSave(...args),
  recoverHostedPracticeVault: (...args: unknown[]) => mockCloudRecover(...args),
}));
const mockNative = jest.fn();
const mockOpen = jest.fn();
const mockSet = jest.fn();
const mockGet = jest.fn();
jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: {WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'local'}, SECURITY_LEVEL: {SECURE_SOFTWARE: 'protected'},
  setGenericPassword: (...args: unknown[]) => mockSet(...args),
  getGenericPassword: (...args: unknown[]) => mockGet(...args),
}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({
  default: {practiceVaultRecovery: (...args: unknown[]) => mockNative(...args), openPracticeVaultEntry: (...args: unknown[]) => mockOpen(...args)},
}));
jest.mock('uuid', () => ({v4: () => '01020304-0102-0304-0506-010203040506'}));

const code = 'a'.repeat(64);
const fingerprint = 'b'.repeat(64);
const wrapped = 'c'.repeat(146);
const packet = {vaultId: '01020304010203040506010203040506', wrapped, fingerprint};

beforeEach(() => {
  mockNative.mockReset().mockImplementation(async (_id, input, _wrapped, creating) => {
    if (creating) return JSON.stringify({code, wrapped, fingerprint});
    if (input === code) return fingerprint;
    throw new Error('unavailable');
  });
});

test('the vault details become available after the user re-enters the saved code', async () => {
  render(<PracticeVaultRecovery />);
  fireEvent.press(screen.getByText('Create a practice vault'));
  await screen.findByText(code.match(/.{4}/g)!.join('-'));
  fireEvent.press(screen.getByText('I saved my code'));
  const input = screen.getByLabelText('Saved vault recovery code');
  expect(input.props.value).toBe('');
  fireEvent.changeText(input, 'f'.repeat(64));
  fireEvent.press(screen.getByText('Confirm saved code'));
  await screen.findByText('Check the recovery code and the practice vault details.');
  expect(screen.queryByText(JSON.stringify(packet))).toBeNull();
  fireEvent.changeText(input, code);
  fireEvent.press(screen.getByText('Confirm saved code'));
  await screen.findByText(JSON.stringify(packet));
});

test('a fresh screen can recover using the transferred details and saved code', async () => {
  render(<PracticeVaultRecovery />);
  fireEvent.press(screen.getByText('Recover on this device'));
  fireEvent.changeText(screen.getByLabelText('Practice vault details'), JSON.stringify(packet));
  fireEvent.changeText(screen.getByLabelText('Saved vault recovery code'), code.toUpperCase().match(/.{4}/g)!.join('-'));
  fireEvent.press(screen.getByText('Recover practice vault key'));
  await screen.findByText('The vault key was recovered and verified on this device.');
});

test('a mismatched fingerprint or malformed details cannot confirm recovery', async () => {
  await expect(verifyPracticeVault(JSON.stringify({...packet, fingerprint: 'd'.repeat(64)}), code)).rejects.toThrow();
  mockNative.mockClear();
  await expect(verifyPracticeVault('invalid', code)).rejects.toThrow();
  expect(mockNative).not.toHaveBeenCalled();
});

test('only an authenticated entry and its new device wrapper reach protected storage', async () => {
  const entry = '1'.repeat(190);
  const localSecret = '2'.repeat(64);
  const localWrapped = '3'.repeat(146);
  mockOpen.mockResolvedValueOnce(JSON.stringify({wrapped: localWrapped, localSecret}));
  mockSet.mockResolvedValueOnce(true);
  await expect(importPracticeEntry(JSON.stringify({...packet, entry}), code)).resolves.toBe(true);
  const [username, password, options] = mockSet.mock.calls[0];
  expect(JSON.parse(password)).toEqual({vaultId: packet.vaultId, localSecret, wrapped: localWrapped, entry});
  expect(options).toMatchObject({cloudSync: false, accessible: 'local'});
  mockGet.mockResolvedValueOnce({username, password});
  mockOpen.mockResolvedValueOnce('Practice journal entry');
  await expect(reopenPracticeEntry()).resolves.toBe('Practice journal entry');
  expect(mockOpen).toHaveBeenLastCalledWith(packet.vaultId, localSecret, localWrapped, entry, false);
  mockOpen.mockRejectedValueOnce(new Error('Invalid entry'));
  await expect(importPracticeEntry(JSON.stringify({...packet, entry}), code)).rejects.toThrow();
  expect(mockSet).toHaveBeenCalledTimes(1);
  mockGet.mockResolvedValueOnce(false);
  await expect(reopenPracticeEntry()).rejects.toThrow();
});

test('the cloud practice flow re-enters the saved code and recovers on a second device using only the code', async () => {
  mockCloudCreate.mockResolvedValue({owner: 'qa', code, wrapper: packet});
  mockCloudSave.mockResolvedValue(undefined);
  mockCloudRecover.mockResolvedValue(packet.vaultId);
  const origin = render(<PracticeVaultRecovery />);
  fireEvent.press(screen.getByText('Create cloud practice vault'));
  await screen.findByText(code.match(/.{4}/g)!.join('-'));
  expect(mockCloudSave).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('I saved my code'));
  expect(screen.getByLabelText('Saved vault recovery code').props.value).toBe('');
  fireEvent.changeText(screen.getByLabelText('Saved vault recovery code'), code);
  fireEvent.press(screen.getByText('Confirm saved code'));
  await screen.findByText(/Practice vault key saved/);
  expect(mockCloudSave).toHaveBeenCalledWith('qa', packet, code);
  origin.unmount();
  render(<PracticeVaultRecovery />);
  fireEvent.press(screen.getByText('Recover cloud practice vault'));
  expect(screen.queryByLabelText('Practice vault details')).toBeNull();
  fireEvent.changeText(screen.getByLabelText('Saved vault recovery code'), code);
  fireEvent.press(screen.getByText('Recover practice vault key'));
  await screen.findByText('The vault key was recovered and verified on this device.');
  expect(mockCloudRecover).toHaveBeenCalledWith(code);
});


test('the first phone reloads history, selects the older backup and retries with the saved code', async () => {
  mockHistory.mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]).mockResolvedValueOnce([
    {snapshotId:'newer', createdAt:'2026-11-28T09:00:00Z', bytes:2142},
    {snapshotId:'older', createdAt:'2026-11-27T09:00:00Z', bytes:2141},
  ]);
  mockSelectedRestore.mockRejectedValueOnce(new Error()).mockResolvedValueOnce('entry');
  render(<PracticeVaultRecovery />);
  fireEvent.press(screen.getByText('Restore a backup on this first phone'));
  await screen.findByText(/Could not load backups/);
  fireEvent.press(screen.getByText('Refresh backups'));
  await screen.findByText('No verified backups yet.');
  fireEvent.press(screen.getByText('Refresh backups'));
  fireEvent.press(await screen.findByText(/2141 bytes/));
  fireEvent.changeText(screen.getByLabelText('Saved vault recovery code'), 'wrong');
  fireEvent.press(screen.getByText('Restore this backup'));
  await screen.findByText(/Could not restore this backup/);
  fireEvent.changeText(screen.getByLabelText('Saved vault recovery code'), code);
  fireEvent.press(screen.getByText('Restore this backup'));
  await screen.findByText('The selected journal entry and photo were restored and reopened.');
  expect(mockHistory).toHaveBeenCalledWith(true);
  expect(mockSelectedRestore).toHaveBeenLastCalledWith('older', code, true);
  expect(screen.queryByLabelText('Saved vault recovery code')).toBeNull();
});

test('a first phone can resume its queued backup after an interrupted submission', async () => {
  mockBackup.mockRejectedValueOnce(new Error('unconfirmed'));
  mockResume.mockResolvedValueOnce(2141);
  render(<PracticeVaultRecovery />);
  fireEvent.press(screen.getByText('Back up on this first phone'));
  fireEvent.changeText(screen.getByLabelText('Saved vault recovery code'), code);
  fireEvent.press(screen.getByText('Back up entry and photo'));
  await screen.findByText(/Backup could not be confirmed/);
  expect(mockBackup).toHaveBeenCalledWith(expect.any(String), code, true);
  fireEvent.press(screen.getByText('Resume interrupted upload'));
  await screen.findByText('Your practice backup was verified and saved.');
  expect(mockResume).toHaveBeenCalledTimes(1);
  expect(mockBackup).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('Saved vault recovery code')).toBeNull();
});
