import React from 'react';
import {Clipboard, DeviceEventEmitter, Image, Share, Text} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {fireEvent, render, screen, waitFor, within} from '@testing-library/react-native';
import {reopenPracticePhotoReflection} from '../readPracticePhotoReflection';
import {JournalBackupEntryReview} from '../JournalBackupEntryReview';
import SampleLocalBackup from '../SampleLocalBackup';
import {compareLocalSnapshotResult, inspectLocalSnapshotResult, planStagedLocalSnapshot, prepareJournalPhotoManifest} from '../prepareJournalPhotoManifest';
import {createJournalBackup, JOURNAL_BACKUP_RESTORE_POLICY} from '../../services/journalBackupContract';
import {reviewJournalBackupEntries} from '../../services/compareJournalBackupEntries';
import {restoreSavedSessionNote} from '../../services/journalSavedSessionNoteRestore';
import {planInventorySample} from '../journalStagedBackup';
import archive from '../../native/NativeJournalArchiveCrypto';
import {beginSampleComparison, restoreSharedPhotoTransfer} from '../journalSharedPhotoTransferProbe';

jest.mock('react-native-keychain', () => ({getGenericPassword: jest.fn()}));
jest.mock('../readPracticePhotoReflection', () => ({reopenPracticePhotoReflection: jest.fn()}));
jest.mock('uuid', () => ({v5: jest.requireActual(require('node:path').resolve(require.resolve('uuid/package.json'), '../dist/cjs/v5.js')).default, v4: require('node:crypto').randomUUID}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({__esModule: true, default: {restoreManagedPhotos: jest.fn(), readLocalRestoreFrame: jest.fn(), accessManagedPhoto: jest.fn(), saveLocalSnapshot: jest.fn(), openLocalSnapshot: jest.fn(), verifyLocalSnapshot: jest.fn(), describeLocalPickerPhoto: jest.fn(), inspectLocalPickerPhoto: jest.fn(), saveInventorySample: jest.fn(), chooseSampleBackupFile: jest.fn(), finishSampleRestorePreview: jest.fn()}}));
jest.mock('../journalSharedPhotoTransferProbe', () => ({restoreSharedPhotoTransfer: jest.fn(), beginSampleComparison: jest.fn()}));
jest.mock('../journalStagedBackup', () => ({planInventorySample: jest.fn()}));
jest.mock('../../theme/ThemeContext', () => ({useTheme: () => ({colors: {text: 'black'}})}));
jest.mock('react-native-get-random-values', () => {
  Object.defineProperty(globalThis, 'crypto', {configurable: true, value: require('node:crypto').webcrypto});
  return {};
});

const previewId = 'a'.repeat(32);
const selectedPreview = JSON.stringify({previewId, entries: 2, photos: 2, photoBytes: 3840000});
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(archive.finishSampleRestorePreview).mockResolvedValue('fixture');
});

it('offers encrypted backup and restore without development tools in release', () => {
  const development = jest.replaceProperty(globalThis as typeof globalThis & {__DEV__: boolean}, '__DEV__', false);
  try {
    render(<SampleLocalBackup><Text>Weekly reminder</Text></SampleLocalBackup>);
    expect(screen.getByText('Weekly reminder')).toBeOnTheScreen();
    expect(screen.getByText('Save encrypted backup')).toBeOnTheScreen();
    expect(screen.getByText('Restore from backup')).toBeOnTheScreen();
    expect(screen.queryByText('Development backup tools')).toBeNull();
    fireEvent.press(screen.getByText('Save encrypted backup'));
    expect(screen.queryByText('Weekly reminder')).toBeNull();
    expect(screen.getByRole('header', {name: 'Save your recovery code'})).toBeOnTheScreen();
    const copy = jest.spyOn(Clipboard, 'setString').mockImplementation(() => {});
    try {
      const code = screen.getByTestId('sample-backup-recovery-code').props.children;
      fireEvent.press(screen.getByRole('button', {name: 'Copy code'}));
      expect(copy).toHaveBeenCalledWith(code.replace('\n', '-'));
      expect(screen.getByRole('button', {name: 'Copied'})).toBeOnTheScreen();
      expect(screen.getByRole('button', {name: 'Choose save location'})).toBeDisabled();
      fireEvent.press(screen.getByRole('checkbox', {name: 'I saved my recovery code'}));
      expect(screen.getByRole('button', {name: 'Choose save location'})).toBeEnabled();
      fireEvent.press(screen.getByRole('button', {name: 'Cancel'}));
      fireEvent.press(screen.getByText('Save encrypted backup'));
      expect(screen.getByRole('button', {name: 'Copy code'})).toBeOnTheScreen();
      expect(screen.getByRole('button', {name: 'Choose save location'})).toBeDisabled();
    } finally {
      copy.mockRestore();
    }
  } finally {
    development.restore();
  }
});

it('offers a dated recovery note and keeps confirmation explicit after sharing or cancelling', async () => {
  const share = jest.spyOn(Share, 'share')
    .mockResolvedValueOnce({action: Share.dismissedAction})
    .mockResolvedValueOnce({action: Share.sharedAction})
    .mockRejectedValueOnce(new Error('Unavailable'));
  try {
    render(<SampleLocalBackup />);
    fireEvent.press(screen.getByText('Save encrypted backup'));
    const recoveryCode = screen.getByTestId('sample-backup-recovery-code').props.children.replace('\n', '-');
    const saveCode = () => screen.getByRole('button', {name: 'Save recovery code…'});
    expect(share).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 3; attempt++) {
      fireEvent.press(saveCode());
      await waitFor(() => expect(saveCode()).toBeEnabled());
      expect(screen.getByRole('checkbox')).not.toBeChecked();
      expect(screen.getByRole('button', {name: 'Choose save location'})).toBeDisabled();
    }
    const note = share.mock.calls[0][0].message!;
    expect(note.startsWith('Journal by siFia backup · ')).toBe(true);
    expect(note.split('\n')[0]).toMatch(/\d{4}/);
    expect(note.endsWith('\n\nRecovery code\n' + recoveryCode)).toBe(true);
    expect(share.mock.calls.every(([content]) => content.message === note)).toBe(true);
    expect(screen.getByText(/Couldn’t open save options/)).toBeOnTheScreen();
    expect(screen.getByRole('button', {name: 'Copy code'})).toBeEnabled();
    expect(archive.saveLocalSnapshot).not.toHaveBeenCalled();
  } finally {
    share.mockRestore();
  }
});

function openPracticeTools() {
  const view = render(<SampleLocalBackup />);
  fireEvent.press(screen.getByRole('button', {name: 'Development backup tools'}));
  return view;
}

it('requires a saved recovery code and preserves it if the save picker is cancelled', async () => {
  openPracticeTools();
  fireEvent.press(screen.getByText('Save sample backup'));
  const code = screen.getByTestId('sample-backup-recovery-code').props.children;
  expect(screen.getByRole('button', {name: 'Choose save location'})).toBeDisabled();
  fireEvent.press(screen.getByRole('checkbox'));
  jest.mocked(archive.chooseSampleBackupFile).mockResolvedValueOnce('').mockResolvedValueOnce('saved');
  fireEvent.press(screen.getByText('Choose save location'));
  await waitFor(() => expect(screen.getByText('Choose save location')).toBeOnTheScreen());
  expect(screen.getByTestId('sample-backup-recovery-code').props.children).toBe(code);
  expect(screen.queryByText('Sample backup saved.')).toBeNull();
  fireEvent.press(screen.getByText('Choose save location'));
  expect(await screen.findByText('Sample backup saved.')).toBeOnTheScreen();
  expect(archive.chooseSampleBackupFile).toHaveBeenCalledWith(true, code.replace(/[-\s]/g, ''));
  expect(screen.queryByTestId('sample-backup-recovery-code')).toBeNull();
});

it('blocks malformed codes, handles cancelled or invalid files, and reports success only after restore', async () => {
  openPracticeTools();
  fireEvent.press(screen.getByText('Restore sample backup'));
  const input = screen.getByLabelText('Backup recovery code');
  fireEvent.changeText(input, 'bad');
  expect(screen.getByRole('button', {name: 'Choose backup file'})).toBeDisabled();
  fireEvent.changeText(input, 'ABCD-'.repeat(7) + 'ABCD');
  jest.mocked(archive.chooseSampleBackupFile).mockResolvedValueOnce('').mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(selectedPreview);
  fireEvent.press(screen.getByText('Choose backup file'));
  await waitFor(() => expect(screen.getByText('Choose backup file')).toBeOnTheScreen());
  fireEvent.press(screen.getByText('Choose backup file'));
  expect(await screen.findByText(/Could not preview/)).toBeOnTheScreen();
  expect(restoreSharedPhotoTransfer).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('Choose backup file'));
  expect(await screen.findByText('2 sample entries · 2 photos')).toBeOnTheScreen();
  expect(archive.finishSampleRestorePreview).not.toHaveBeenCalled();
  expect(restoreSharedPhotoTransfer).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('Confirm sample restore'));
  expect(await screen.findByText('Restored and verified 2 sample entries and 2 photos.')).toBeOnTheScreen();
  expect(archive.chooseSampleBackupFile).toHaveBeenCalledWith(false, 'abcd'.repeat(8));
  expect(restoreSharedPhotoTransfer).toHaveBeenCalledWith('fixture');
});

it.each(['cancel', 'unmount'])('discards a preview on %s without restoring journal data', async action => {
  const view = openPracticeTools();
  fireEvent.press(screen.getByText('Restore sample backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), 'b'.repeat(32));
  jest.mocked(archive.chooseSampleBackupFile).mockResolvedValueOnce(selectedPreview);
  fireEvent.press(screen.getByText('Choose backup file'));
  await screen.findByText('Confirm sample restore');
  if (action === 'unmount') {view.unmount();} else {fireEvent.press(screen.getByText('Cancel'));}
  expect(archive.finishSampleRestorePreview).toHaveBeenCalledTimes(1);
  expect(archive.finishSampleRestorePreview).toHaveBeenCalledWith(previewId, '', false);
  expect(restoreSharedPhotoTransfer).not.toHaveBeenCalled();
});

it('discards the verified selection if the picker returns after leaving the screen', async () => {
  let finishPicking!: (result: string) => void;
  jest.mocked(archive.chooseSampleBackupFile).mockReturnValueOnce(new Promise(resolve => {
    finishPicking = resolve;
  }));
  const view = openPracticeTools();
  fireEvent.press(screen.getByText('Restore sample backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), 'b'.repeat(32));
  fireEvent.press(screen.getByText('Choose backup file'));
  view.unmount();
  finishPicking(selectedPreview);
  await waitFor(() => expect(archive.finishSampleRestorePreview).toHaveBeenCalledWith(previewId, '', false));
  expect(restoreSharedPhotoTransfer).not.toHaveBeenCalled();
});

it.each(['confirm', 'cancel'])('shows both sample texts before %s', async action => {
  const sample = {deviceText: 'Call Mom after dinner.', discard: jest.fn(), keepBoth: jest.fn(), reviewRevision: jest.fn(), alreadyRestored: jest.fn()};
  jest.mocked(beginSampleComparison).mockResolvedValue(sample);
  jest.mocked(archive.chooseSampleBackupFile).mockResolvedValue(JSON.stringify({
    ...JSON.parse(selectedPreview), firstContent: 'Call Mom.',
  }));
  openPracticeTools();
  fireEvent.press(screen.getByText('Restore sample backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), 'b'.repeat(32));
  fireEvent.press(screen.getByText('Choose backup file'));
  fireEvent.press(await screen.findByText('Compare with an existing sample journal'));
  expect(await screen.findByText('Call Mom after dinner.')).toBeOnTheScreen();
  expect(screen.getByText('Call Mom.')).toBeOnTheScreen();
  expect(archive.finishSampleRestorePreview).not.toHaveBeenCalled();
  if (action === 'cancel') {
    fireEvent.press(screen.getByText('Cancel'));
    expect(sample.keepBoth).not.toHaveBeenCalled();
    expect(archive.finishSampleRestorePreview).toHaveBeenCalledWith(previewId, '', false);
  } else {
    fireEvent.press(screen.getByText('Keep both and restore sample'));
    expect(await screen.findByText(/All 4 sample entries/)).toBeOnTheScreen();
    expect(sample.keepBoth).toHaveBeenCalledWith('fixture');
  }
  expect(sample.discard).toHaveBeenCalled();
  expect(restoreSharedPhotoTransfer).not.toHaveBeenCalled();
});

it('recognizes a second verified selection before staging photos and still previews a different backup', async () => {
  const archiveDigest = '1'.repeat(64);
  const sample = {
    deviceText: 'Call Mom after dinner.', discard: jest.fn(), keepBoth: jest.fn(), reviewRevision: jest.fn(),
    alreadyRestored: jest.fn(async (digest: string) => digest === archiveDigest),
  };
  jest.mocked(beginSampleComparison).mockResolvedValue(sample);
  const view = openPracticeTools();
  async function select(id: string, digest: string) {
    jest.mocked(archive.chooseSampleBackupFile).mockResolvedValueOnce(JSON.stringify({
      ...JSON.parse(selectedPreview), previewId: id, firstContent: 'Call Mom.', archiveDigest: digest,
    }));
    fireEvent.press(screen.getByText('Restore sample backup'));
    fireEvent.changeText(screen.getByLabelText('Backup recovery code'), 'b'.repeat(32));
    fireEvent.press(screen.getByText('Choose backup file'));
  }
  await select(previewId, archiveDigest);
  fireEvent.press(await screen.findByText('Compare with an existing sample journal'));
  fireEvent.press(await screen.findByText('Keep both and restore sample'));
  await screen.findByText(/All 4 sample entries/);
  const secondId = '2'.repeat(32);
  await select(secondId, archiveDigest);
  await screen.findByText(/You already restored this backup/);
  expect(archive.finishSampleRestorePreview).toHaveBeenCalledTimes(2);
  expect(archive.finishSampleRestorePreview).toHaveBeenLastCalledWith(secondId, '', false);
  expect(sample.keepBoth).toHaveBeenCalledTimes(1);
  await select('3'.repeat(32), '4'.repeat(64));
  expect(await screen.findByText('Compare with an existing sample journal')).toBeOnTheScreen();
  view.unmount();
  expect(sample.discard).toHaveBeenCalledTimes(1);
});

it.each([
  ['keep device', undefined], ['keep both', undefined], ['missing original', undefined],
  ['keep device', 'added'], ['keep both', 'added'], ['keep device', 'replaced'], ['keep both', 'replaced'],
])('reviews a related backup before a decision: %s, %s', async (choice, photoChange) => {
  const digest = '1'.repeat(64);
  const revised = {...JSON.parse(selectedPreview), baseDigest: digest, archiveDigest: '3'.repeat(64),
    firstContent: 'Call Mom on Sunday.', updatedAt: '2026-11-20T00:00:00Z',
    photoChange, photos: photoChange === 'added' ? 3 : 2};
  const keepBoth = jest.fn(async (stage?: () => Promise<string>) => {if (stage) {await stage();}});
  const sample = {deviceText: 'Call Mom after dinner.', discard: jest.fn(), keepBoth: jest.fn(),
    alreadyRestored: jest.fn().mockResolvedValue(false),
    reviewRevision: jest.fn().mockResolvedValue({deviceText: 'I called Mom today.', keepBoth})};
  jest.mocked(beginSampleComparison).mockResolvedValue(sample);
  openPracticeTools();
  async function pick(value: object) {
    jest.mocked(archive.chooseSampleBackupFile).mockResolvedValueOnce(JSON.stringify(value));
    fireEvent.press(screen.getByText('Restore sample backup'));
    fireEvent.changeText(screen.getByLabelText('Backup recovery code'), 'b'.repeat(32));
    fireEvent.press(screen.getByText('Choose backup file'));
  }
  if (choice !== 'missing original') {
    await pick({...JSON.parse(selectedPreview), firstContent: 'Call Mom.', archiveDigest: digest});
    fireEvent.press(await screen.findByText('Compare with an existing sample journal'));
    fireEvent.press(await screen.findByText('Keep both and restore sample'));
    await screen.findByText(/All 4 sample entries/);
  }
  await pick(revised);
  if (choice === 'missing original') {
    await screen.findByText(/Open the original sample backup/);
  } else {
    await screen.findByText('I called Mom today.');
    expect(screen.getByText('Call Mom on Sunday.')).toBeOnTheScreen();
    if (photoChange) {
      expect(screen.getByText(photoChange === 'added' ? /with one extra photo/ : /with a different second photo/)).toBeOnTheScreen();
    }
    expect(keepBoth).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText(choice === 'keep both' ? 'Keep both versions' : 'Keep my device version'));
    await screen.findByText(choice === 'keep both' ? /Added the revised entry/ : 'Kept your device version.');
  }
  expect(keepBoth).toHaveBeenCalledTimes(choice === 'keep both' ? 1 : 0);
  expect(archive.finishSampleRestorePreview).toHaveBeenLastCalledWith(previewId, photoChange && choice === 'keep both' ? 'b'.repeat(32) : '', Boolean(photoChange && choice === 'keep both'));
});

it.each([0, 300])('shows the verified count and handles confirmation for %i entries', async entries => {
  const digest = 'b'.repeat(64);
  jest.mocked(planInventorySample).mockReturnValue({
    plan: {valid: true, fatal: [], warnings: [], operations: [], operationCounts: {},
      clearOwnedKeysMatching: [], requiresRollbackSnapshot: true, interruptionHandling: JOURNAL_BACKUP_RESTORE_POLICY.interruptionHandling},
    entries, photos: 0, photoBytes: 0, archiveDigest: digest,
  });
  jest.mocked(archive.chooseSampleBackupFile).mockResolvedValueOnce(JSON.stringify({previewId, inventory: {}}));
  openPracticeTools();
  fireEvent.press(screen.getByText('Restore sample backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), 'b'.repeat(32));
  fireEvent.press(screen.getByText('Choose backup file'));
  await screen.findByText(entries + ' sample entries · 0 photos');
  if (entries) {
    fireEvent.press(screen.getByText('Confirm sample restore'));
    await waitFor(() => expect(restoreSharedPhotoTransfer).toHaveBeenCalledWith('fixture', digest));
  } else {
    expect(screen.queryByText('Confirm sample restore')).toBeNull();
    fireEvent.press(screen.getByText('Cancel'));
    expect(archive.finishSampleRestorePreview).toHaveBeenCalledWith(previewId, '', false);
  }
});

it('exports only a bounded custom entry count after the recovery code is acknowledged', async () => {
  openPracticeTools();
  fireEvent.press(screen.getByText('Save a custom sample'));
  const choose = () => screen.getByRole('button', {name: 'Choose save location'});
  const count = screen.getByLabelText('Number of sample entries');
  expect(count.props.value).toBe('300');
  expect(choose()).toBeDisabled();
  fireEvent.press(screen.getByRole('checkbox'));
  for (const invalid of ['', '301', '-1', '1.5']) {
    fireEvent.changeText(count, invalid);
    expect(choose()).toBeDisabled();
  }
  fireEvent.changeText(count, '0');
  jest.mocked(archive.saveInventorySample).mockResolvedValueOnce('saved');
  fireEvent.press(choose());
  await screen.findByText('Sample backup saved.');
  expect(archive.saveInventorySample).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{32}$/), 0);
});

it('checks on-device counts only on request and keeps journal text and photo paths out of the screen', async () => {
  jest.mocked(archive.inspectLocalPickerPhoto).mockResolvedValue(-1);
  const fixture = {id: 'r1', type: 'free', selected_date: '2026-09-17',
    created_at: '2026-09-17T12:00:00Z', updated_at: '2026-09-17T12:00:00Z', content: 'private writing',
    metadata: {journalBlocks: [{kind: 'photo', uri: 'file:///private-photo'}]}};
  const rows: [string, string][] = [
    ['reflection_local:free:2026-09-17:r1', JSON.stringify(fixture)],
    ['reflection_local:free:2026-09-17:r2', JSON.stringify({...fixture, id: 'r2', deleted: true})],
  ];
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue(rows.map(([key]) => key));
  jest.mocked(AsyncStorage.multiGet).mockResolvedValue(rows);
  openPracticeTools();
  expect(AsyncStorage.getAllKeys).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('Check local journal counts'));
  expect(await screen.findByText(/entries: 1\. Photo references in their journal blocks: 1\. Readable photo files: 0\. Missing: 1/)).toBeOnTheScreen();
  expect(screen.queryByText(/private writing|private-photo/)).toBeNull();
  expect(archive.chooseSampleBackupFile).not.toHaveBeenCalled();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  jest.mocked(AsyncStorage.multiGet).mockRejectedValue(new Error('private writing'));
  fireEvent.press(screen.getByText('Check local journal counts'));
  expect(await screen.findByText(/Could not verify a complete local journal snapshot/)).toBeOnTheScreen();
  expect(screen.queryByText(/private writing|private-photo|Photo references in/)).toBeNull();
});


it('fingerprints a shared photo once and reports when it disappears', async () => {
  const uri = 'file:///test/51ebc779-2f01-45ca-ac72-906f4ea014a0.png';
  const records: [string, string][] = ['r1', 'r2'].map(id => [
    'reflection_local:free:2026-09-17:' + id, JSON.stringify({id, type: 'free', selected_date: '2026-09-17',
      created_at: '2026-09-17T12:00:00Z', updated_at: '2026-09-17T12:00:00Z', content: 'private writing',
      metadata: {journalBlocks: [{id: 'picture', kind: 'photo', uri}]}}),
  ]);
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue(records.map(([key]) => key));
  jest.mocked(AsyncStorage.multiGet).mockResolvedValue(records);
  jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('15:' + 'a'.repeat(64));
  openPracticeTools();
  fireEvent.press(screen.getByText('Check photo links for export'));
  expect(await screen.findByText(/Distinct photos: 1, 15 bytes/)).toBeOnTheScreen();
  expect(archive.describeLocalPickerPhoto).toHaveBeenCalledTimes(1);
  const original = await createJournalBackup();
  const manifest = await prepareJournalPhotoManifest(original, archive.describeLocalPickerPhoto);
  const [asset] = manifest.assets;
  expect(asset).toMatchObject({mediaType: 'image/png', byteLength: 15, sha256: 'a'.repeat(64), ownerRecordId: 'r1'});
  for (const entry of manifest.backup.inventory.reflectionRecords) {
    expect(entry.metadata?.journalBlocks).toEqual([{id: 'picture', kind: 'photo', uri: asset.path}]);
  }
  expect(JSON.stringify(manifest)).not.toContain(uri);
  expect(original.inventory.reflectionRecords[0].metadata?.journalBlocks).toEqual([{id: 'picture', kind: 'photo', uri}]);
  jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('-1');
  fireEvent.press(screen.getByText('Check photo links for export'));
  expect(await screen.findByText(/Could not prepare photo links/)).toBeOnTheScreen();
  expect(screen.queryByText(/private writing|51ebc779/)).toBeNull();
  expect(archive.saveInventorySample).not.toHaveBeenCalled();
});

it('verifies the encrypted snapshot privately and reports a failed readback', async () => {
  const uri = 'file:///example/12345678-1234-1234-1234-123456789abc.jpg';
  const rows: [string, string][] = ['r1', 'r2'].map(id => ['reflection_local:free:2026-09-17:' + id,
    JSON.stringify({id, type: 'free', selected_date: '2026-09-17', created_at: '2026-09-17T12:00:00Z',
      updated_at: '2026-09-17T12:00:00Z', content: 'private writing 🙏',
      metadata: {journalBlocks: [{id: 'picture', kind: 'photo', uri}]}})]);
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue(rows.map(([key]) => key));
  jest.mocked(AsyncStorage.multiGet).mockResolvedValue(rows);
  const sha = 'b'.repeat(64);
  jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('42:' + sha);
  jest.mocked(archive.verifyLocalSnapshot).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  openPracticeTools();
  fireEvent.press(screen.getByText('Verify encrypted local snapshot'));
  await screen.findByText(/Encrypted and read back .* records and 1 photo\./);
  const [manifest, sources] = jest.mocked(archive.verifyLocalSnapshot).mock.calls[0];
  expect(manifest).toContain('private writing 🙏');
  expect(manifest).not.toContain(uri);
  expect(sources).toBe(['42', sha, uri].join('\t'));
  expect(archive.describeLocalPickerPhoto).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByText('Verify encrypted local snapshot'));
  await screen.findByText(/Could not verify the encrypted snapshot/);
  expect(screen.queryByText(/private writing|12345678/)).toBeNull();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(archive.chooseSampleBackupFile).not.toHaveBeenCalled();
});

it('exports the authenticated display copy of a managed photo without storing device references in the archive', async () => {
  const leaf = 'd3704920-b888-4430-a981-385c4ea6d7b0.png';
  const ref = 'journal-photo://' + leaf;
  const file = 'file:///private/tmp/' + leaf;
  const row = 'reflection_local:free:2026-09-17:r1';
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([row]);
  jest.mocked(AsyncStorage.multiGet).mockResolvedValue([[row, JSON.stringify({
    id: 'r1', type: 'free', selected_date: '2026-09-17', content: 'Example',
    created_at: '2026-09-17T12:00:00Z', updated_at: '2026-09-17T12:00:00Z',
    metadata: {journalBlocks: [{id: 'photo1', kind: 'photo', uri: ref}]},
  })]]);
  require('react-native-keychain').getGenericPassword.mockResolvedValue({password: 'c'.repeat(64)});
  jest.mocked(archive.accessManagedPhoto).mockResolvedValue(file);
  const digest = 'b'.repeat(64);
  jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('42:' + digest);
  jest.mocked(archive.verifyLocalSnapshot).mockResolvedValue(true);
  openPracticeTools();
  fireEvent.press(screen.getByText('Verify encrypted local snapshot'));
  await screen.findByText(/Encrypted and read back .* records and 1 photo/);
  expect(archive.accessManagedPhoto).toHaveBeenCalledWith(ref, 'c'.repeat(64), false);
  const [manifest, sources] = jest.mocked(archive.verifyLocalSnapshot).mock.calls[0];
  expect(sources).toBe(['42', digest, file].join('\t'));
  expect(JSON.parse(manifest).assets[0].mediaType).toBe('image/png');
  expect(manifest).not.toContain(leaf);
});

it('explains when a linked photo prevents a complete export', async () => {
  const row: [string, string] = ['reflection_local:free:2026-09-17:r1', JSON.stringify({
    id: 'r1', type: 'free', selected_date: '2026-09-17', created_at: '2026-09-17T12:00:00Z',
    updated_at: '2026-09-17T12:00:00Z', content: 'Reflection',
    metadata: {journalBlocks: [{id: 'a', kind: 'photo', uri: 'https://example.invalid/linked.jpg'}]},
  })];
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([row[0]]);
  jest.mocked(AsyncStorage.multiGet).mockResolvedValue([row]);
  render(<SampleLocalBackup />);
  fireEvent.press(screen.getByText('Save encrypted backup'));
  fireEvent.press(screen.getByRole('checkbox'));
  fireEvent.press(screen.getByText('Choose save location'));
  await screen.findByText(/Reflection on 2026-09-17, photo 1\. This photo links to the web/);
  expect(screen.queryByText(/example\.invalid/)).toBeNull();
  expect(archive.saveLocalSnapshot).not.toHaveBeenCalled();
});

it.each([
  ['-1', 'The photo file is missing'],
  ['-2', 'This photo format or location is unsupported'],
  ['-3', 'Journal could not verify this photo'],
  ['-4', 'Adding this photo exceeds the backup size limit'],
])('identifies the blocking photo for native status %s and allows a complete retry', async (status, reason) => {
  const records: [string, string][] = [['reflection_local:free:2026-09-17:r1', JSON.stringify({
    id: 'r1', type: 'free', selected_date: '2026-09-17', created_at: '2026-09-17T12:00:00Z',
    updated_at: '2026-09-17T12:00:00Z', content: 'private journal text', metadata: {journalBlocks: [
      {kind: 'photo', uri: 'file:///private/first.jpg'}, {kind: 'text', text: 'private journal text'},
      {kind: 'photo', uri: 'file:///private/second.jpg'},
    ]},
  })]];
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue(records.map(([key]) => key));
  jest.mocked(AsyncStorage.multiGet).mockResolvedValue(records);
  const fingerprint = '42:' + 'b'.repeat(64);
  jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValueOnce(fingerprint)
    .mockResolvedValueOnce(status).mockResolvedValue(fingerprint);
  jest.mocked(archive.saveLocalSnapshot).mockResolvedValueOnce('saved');
  render(<SampleLocalBackup />);
  fireEvent.press(screen.getByText('Save encrypted backup'));
  fireEvent.press(screen.getByRole('checkbox'));
  fireEvent.press(screen.getByText('Choose save location'));
  await screen.findByText(new RegExp('Reflection on 2026-09-17, photo 2\\. ' + reason));
  expect(screen.queryByText(/private journal text|file:\/\/\/private/)).toBeNull();
  expect(archive.saveLocalSnapshot).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('Choose save location'));
  await screen.findByText(/Backup file saved/);
  expect(archive.saveLocalSnapshot).toHaveBeenCalledTimes(1);
});

it('saves only after code confirmation and verifies the selected document without device records', async () => {
  const uri = 'file:///test/12345678-1234-1234-1234-123456789abc.jpg';
  const row: [string, string] = ['reflection_local:free:2026-09-17:r1', JSON.stringify({
    id: 'r1', type: 'free', selected_date: '2026-09-17', created_at: '2026-09-17T12:00:00Z',
    updated_at: '2026-09-17T12:00:00Z', content: 'Private 🙏', metadata: {journalBlocks: [{id: 'a', kind: 'photo', uri}]},
  })];
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([row[0]]);
  jest.mocked(AsyncStorage.multiGet).mockResolvedValue([row]);
  const sha = 'a'.repeat(64);
  jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('123:' + sha);
  jest.mocked(archive.saveLocalSnapshot).mockResolvedValueOnce('').mockResolvedValueOnce('saved');
  const previousExport = '2025-01-01T15:00:00.000Z';
  jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce(previousExport);
  render(<SampleLocalBackup />);
  expect(await screen.findByText('Last saved on this device · ' + new Date(previousExport).toLocaleString())).toBeOnTheScreen();
  expect(screen.getByRole('header', {name: 'Local backup'})).toBeOnTheScreen();
  expect(screen.queryByText('Save sample backup')).toBeNull();
  fireEvent.press(screen.getByText('Save encrypted backup'));
  expect(screen.getByRole('button', {name: 'Choose save location'})).toBeDisabled();
  fireEvent.press(screen.getByRole('checkbox'));
  fireEvent.press(screen.getByText('Choose save location'));
  await waitFor(() => expect(archive.saveLocalSnapshot).toHaveBeenCalledTimes(1));
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  const code = jest.mocked(archive.saveLocalSnapshot).mock.calls[0][0];
  fireEvent.press(await screen.findByText('Choose save location'));
  await screen.findByText(/Backup file saved/);
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
  const [key, savedDate] = jest.mocked(AsyncStorage.setItem).mock.calls[0];
  expect(key).toBe('journal:device:last-local-export-at');
  expect(Date.parse(savedDate)).toBeGreaterThan(Date.parse(previousExport));
  expect(screen.getByText('Last saved on this device · ' + new Date(savedDate).toLocaleString())).toBeOnTheScreen();
  jest.mocked(AsyncStorage.setItem).mockClear();
  const [savedCode, manifest, files] = jest.mocked(archive.saveLocalSnapshot).mock.calls[1];
  expect(savedCode).toBe(code);
  expect(files).toBe('123\t' + sha + '\t' + uri);
  expect(manifest).not.toContain(uri);
  const evidence = {photos: [[123, sha]], manifestByteLength: Buffer.byteLength(manifest), containerByteLength: 50000};
  const reply = (obj: object) => JSON.stringify(obj) + '\n' + manifest;
  expect(inspectLocalSnapshotResult(reply(evidence)).containerBytes).toBe(50000);
  expect(() => inspectLocalSnapshotResult(reply({...evidence, photos: [[123, 'b'.repeat(64)]]}))).toThrow();
  expect(() => inspectLocalSnapshotResult(reply({...evidence, photos: []}))).toThrow();
  expect(() => inspectLocalSnapshotResult(reply({...evidence, manifestByteLength: 1}))).toThrow();
  const broken = JSON.parse(manifest);
  broken.backup.inventory.reflectionRecords[0].metadata.journalBlocks[0].uri = 'objects/00000000-0000-4000-8000-000000000000';
  const invalidManifest = JSON.stringify(broken);
  expect(() => inspectLocalSnapshotResult(JSON.stringify({...evidence, manifestByteLength: Buffer.byteLength(invalidManifest)}) +
    '\n' + invalidManifest)).toThrow('Unrecognized archive attachment reference');
  jest.mocked(AsyncStorage.getAllKeys).mockClear().mockRejectedValue(new Error('Fresh device'));
  jest.mocked(archive.openLocalSnapshot).mockResolvedValueOnce('').mockResolvedValueOnce(reply(evidence));
  fireEvent.press(screen.getByText('Restore from backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), code);
  fireEvent.press(screen.getByText('Choose backup file'));
  await waitFor(() => expect(archive.openLocalSnapshot).toHaveBeenCalledWith(code));
  fireEvent.press(await screen.findByText('Choose backup file'));
  await screen.findByText(/Journal couldn’t check which entries/);
  fireEvent.press(screen.getByText('View backup details'));
  expect(screen.getByText('1 record in this backup')).toBeOnTheScreen();
  expect(screen.getByText('Reflections · 1')).toBeOnTheScreen();
  expect(screen.getByText('Attached photos · 1')).toBeOnTheScreen();
  expect(screen.queryByText('Confirm restore to test journal')).toBeNull();
  expect(screen.queryByText('Confirm sample restore')).toBeNull();
  expect(screen.queryByLabelText('Backup recovery code')).toBeNull();
  expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
  const compare = () => screen.getByText('Check again');
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([]);
  fireEvent.press(compare());
  fireEvent.press(await screen.findByText('Only in backup · 1'));
  expect(screen.getByText('Held because an attachment could not be restored.')).toBeOnTheScreen();
  expect(screen.queryByText('Restore 1 item')).toBeNull();
  fireEvent.press(screen.getByText('Back to summary'));
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([row[0]]);
  fireEvent.press(compare());
  await screen.findByText('Matching · 1');
  jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('123:' + 'b'.repeat(64));
  fireEvent.press(compare());
  fireEvent.press(await screen.findByRole('button', {name: 'Need review · 1'}));
  expect(screen.getByText('The attached photos differ.')).toBeOnTheScreen();
  expect(screen.getByText('Backup · Reflection · 2026-09-17')).toBeOnTheScreen();
  expect(screen.getByText('On device · Reflection · 2026-09-17')).toBeOnTheScreen();
  expect(screen.getAllByText('Private 🙏')).toHaveLength(2);
  fireEvent.press(screen.getByRole('button', {name: 'Back to summary'}));
  expect(screen.queryByText('Private 🙏')).toBeNull();
  jest.mocked(archive.describeLocalPickerPhoto).mockRejectedValue(new Error('missing photo'));
  fireEvent.press(compare());
  await screen.findByText(/Journal couldn’t check which entries/);
  expect(screen.queryByText('Need review · 1')).toBeNull();
  expect(archive.finishSampleRestorePreview).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('Close'));
  expect(screen.queryByText('View backup details')).toBeNull();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(screen.queryByText(/Private 🙏/)).toBeNull();
});

it('compares a single cloud note without opening unrelated photos and still detects a local edit', async () => {
  const {rows} = useRestoreTestStorage();
  const {createLocalReflection} = require('../../storage/reflectionStorage') as typeof import('../../storage/reflectionStorage');
  const day = '2026-11-29';
  const note = await createLocalReflection({type: 'sermon', selected_date: day, title: 'Selected', content: 'Original'});
  const backup = await createJournalBackup(day + 'T12:00:00Z');
  const describe = jest.fn(async () => '-2');
  const json = JSON.stringify(await prepareJournalPhotoManifest(backup, describe));
  const size = Buffer.byteLength(json);
  const document = JSON.stringify({photos: [], manifestByteLength: size, containerByteLength: size + 1000}) + '\n' + json;
  await createLocalReflection({type: 'sermon', selected_date: day, title: 'Other', content: JSON.stringify({
    blocks: [{id: 'old', kind: 'photo', uri: 'file:///old-picker/missing.png'}],
  })});
  const compare = () => compareLocalSnapshotResult(document, describe, false, 'saved-session-note');
  expect((await compare()).groups.matching).toHaveLength(1);
  const key = backup.inventory.recordLocations.reflectionRecords[0].key;
  rows.set(key, JSON.stringify({...note, content: 'Edited here'}));
  expect((await compare()).groups.review).toHaveLength(1);
  expect(describe).not.toHaveBeenCalled();
});

it('restores a deleted Session Note through the local file screen and publishes the recovered Moment', async () => {
  useRestoreTestStorage();
  const {createLocalReflection, deleteLocalReflection, getLocalReflections} =
    require('../../storage/reflectionStorage') as typeof import('../../storage/reflectionStorage');
  const day = '2026-11-29';
  const content = JSON.stringify({format: 'sermon_notes_v1', blocks: [{kind: 'text', text: 'Test writing'}]});
  const original = await createLocalReflection({type: 'sermon', source: 'sermon_notes', selected_date: day,
    title: 'Test session', content, metadata: {sessionNoteType: 'meeting'}});
  let snapshot = '';
  jest.mocked(archive.saveLocalSnapshot).mockImplementation(async (_code, manifest) => {
    const size = Buffer.byteLength(manifest);
    snapshot = JSON.stringify({photos: [], manifestByteLength: size, containerByteLength: size + 1000}) + '\n' + manifest;
    return 'saved';
  });
  render(<SampleLocalBackup />);
  fireEvent.press(screen.getByText('Save encrypted backup'));
  const code = screen.getByTestId('sample-backup-recovery-code').props.children;
  fireEvent.press(screen.getByRole('checkbox'));
  fireEvent.press(screen.getByText('Choose save location'));
  await screen.findByText('Backup file saved.');
  await deleteLocalReflection(original.id, 'sermon', day);
  jest.mocked(archive.openLocalSnapshot).mockResolvedValue(snapshot);
  fireEvent.press(screen.getByText('Restore from backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), code);
  fireEvent.press(screen.getByText('Choose backup file'));
  expect(screen.queryByText('Only in backup · 1')).toBeNull();
  const restore = await screen.findByRole('button', {name: 'Restore Session Note'});
  expect(await getLocalReflections('sermon', day)).toEqual([]);
  const refreshed = jest.fn();
  const subscription = DeviceEventEmitter.addListener('reflection_saved', refreshed);
  try {
    fireEvent.press(restore);
    await screen.findByText('Session Note restored. Find it in Moments under November 29, 2026.');
    const entries = await getLocalReflections('sermon', day);
    expect(entries).toHaveLength(1);
    const [copy] = entries;
    expect(copy).toMatchObject({title: 'Test session', content, selected_date: day});
    expect(refreshed).toHaveBeenCalledWith({type: 'sermon', date: day, canonicalIds: [copy.id]});
    const {getCanonicalMomentTimeline} = require('../../services/momentTimelineService') as typeof import('../../services/momentTimelineService');
    expect(await getCanonicalMomentTimeline()).toContainEqual(expect.objectContaining({kind: 'sermon', selectedDate: day, canonicalIds: [copy.id]}));
  } finally {
    subscription.remove();
  }
});

it('preserves a title the author deliberately ended with the old restore label', () => {
  const {restoredSessionNote, withOriginalSessionTitle} = require('../../utils/sessionNoteRestoreTitle') as typeof import('../../utils/sessionNoteRestoreTitle');
  const title = 'Sunday (recovered copy)';
  const original = {id: 'ee8add37-0455-42d0-8592-b12e0310f5c1', title, type: 'sermon',
    created_at: '', updated_at: '', selected_date: '2026-11-29', content: '', version: 1};
  const restored = restoredSessionNote(original, 'bd86b2a1-d460-52b6-af32-8ec3baf99be7');
  expect(withOriginalSessionTitle(restored).title).toBe(title);
  expect(restoredSessionNote(restored, '9900f69b-da4b-5bc1-9938-be7917bb815b').title).toBe(title);
});

it.each([false, true])('recovers a deleted Session Note from a whole-journal backup (cloud account %s)', async cloud => {
  const {rows} = useRestoreTestStorage();
  const {createLocalReflection, deleteLocalReflection, getLocalReflections, getAllLocalReflectionsByType} =
    require('../../storage/reflectionStorage') as typeof import('../../storage/reflectionStorage');
  const day = '2026-11-29';
  const note = await createLocalReflection({type: 'sermon', selected_date: day, title: 'Saved note', content: 'Original'});
  const other = await createLocalReflection({type: 'sermon', selected_date: day, title: 'Another note', content: 'Keep'});
  const backup = await createJournalBackup(day + 'T12:00:00Z');
  const key = backup.inventory.recordLocations.reflectionRecords.find(row => row.id === note.id)!.key;
  const describe = jest.fn(async () => '-2');
  const json = JSON.stringify(await prepareJournalPhotoManifest(backup, describe));
  const size = Buffer.byteLength(json);
  const document = JSON.stringify({photos: [], manifestByteLength: size, containerByteLength: size + 1000}) + '\n' + json;
  const account = cloud ? {owner: '12345678-1234-4123-8123-123456789012', checkOwner: jest.fn(async () => {})} : undefined;
  const compare = () => compareLocalSnapshotResult(document, describe, false, 'journal', account);
  await deleteLocalReflection(note.id, 'sermon', day);
  expect(await getLocalReflections('sermon', day)).toEqual([other]);
  const tombstone = rows.get(key)!;
  rows.set(key, JSON.stringify({...JSON.parse(tombstone), linked_account_id: 'another-account'}));
  expect((await compare()).count).toBe(0);
  rows.set(key, tombstone);
  const preview = await compare();
  expect(preview).toMatchObject({count: 1, recoveredSessionNotes: 1});
  await preview.confirm();
  const notes = await getLocalReflections('sermon', day);
  const copy = notes.find(row => row.id !== other.id)!;
  expect(copy).toMatchObject({title: 'Saved note', selected_date: day, content: 'Original'});
  const reflections = await getAllLocalReflectionsByType('sermon');
  expect(reflections).toEqual(expect.arrayContaining([copy, other]));
  const {buildMomentTimeline} = require('../../services/momentTimelineService') as typeof import('../../services/momentTimelineService');
  const timeline = buildMomentTimeline({reflections, prayers: [], journalEntries: [], bibleStudies: []});
  expect(timeline).toContainEqual(expect.objectContaining({kind: 'sermon', selectedDate: day, canonicalIds: [copy.id]}));
  // A previous release could append the same suffix more than once.
  const copyKey = `reflection_local:sermon:${day}:${copy.id}`;
  rows.set(copyKey, JSON.stringify({...copy, title: 'Saved note (recovered copy) (recovered copy)'}));
  expect((await getAllLocalReflectionsByType('sermon')).find(row => row.id === copy.id)?.title).toBe('Saved note');
  expect((await compare()).groups.matching.map(row => row.id)).toContain(copy.id);
  expect(rows.get(key)).toBe(tombstone);
  expect(await compare()).toMatchObject({count: 0, recoveredSessionNotes: 0});
});

it.each([
  {state: 'edited', scope: 'saved-session-note-copy'},
  {state: 'deleted', scope: 'saved-session-note-copy'},
  {state: 'deleted', scope: 'journal'},
] as const)('keeps the $state original when recovering a note and photo through $scope', async ({state, scope}) => {
  const {rows} = useRestoreTestStorage();
  const {createLocalReflection, updateLocalReflection, deleteLocalReflection, getLocalReflections} =
    require('../../storage/reflectionStorage') as typeof import('../../storage/reflectionStorage');
  const day = '2026-11-29';
  const photo = 'file:///picked/old.png';
  const content = JSON.stringify({blocks: [{id: 'photo', kind: 'photo', uri: photo}]});
  const note = await createLocalReflection({type: 'sermon', selected_date: day, title: 'Original', content});
  const backup = await createJournalBackup(day + 'T12:00:00Z');
  const key = backup.inventory.recordLocations.reflectionRecords[0].key;
  const digest = 'b'.repeat(64);
  const describe = jest.fn(async () => '68:' + digest);
  const manifest = await prepareJournalPhotoManifest(backup, describe);
  const json = JSON.stringify(manifest);
  const document = JSON.stringify({photos: [[68, digest]], manifestByteLength: Buffer.byteLength(json),
    containerByteLength: Buffer.byteLength(json) + 1000, mediaRestoreToken: previewId}) + '\n' + json;
  if (state !== 'edited') await deleteLocalReflection(note.id, 'sermon', day);
  else await updateLocalReflection({...note, title: 'Later title'});
  const originalRecord = rows.get(key);
  require('react-native-keychain').getGenericPassword.mockResolvedValue({password: 'f'.repeat(64)});
  jest.mocked(archive.restoreManagedPhotos).mockResolvedValue(true);
  jest.mocked(archive.accessManagedPhoto).mockResolvedValue('file:///restored/copy.png');
  const compare = () => compareLocalSnapshotResult(document, uri => {
    if (scope === 'journal' && uri === photo) throw new Error('Deleted picker file');
    return describe();
  }, false, scope);
  const beforeRestore = new Map(rows);
  const changedSession = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Session changed'));
  await expect((await compare()).confirm(changedSession)).rejects.toThrow('Session changed');
  expect(rows).toEqual(beforeRestore);
  expect(archive.restoreManagedPhotos).not.toHaveBeenCalled();
  const first = await compare();
  expect(first.count).toBe(1);
  await first.confirm();
  const notes = await getLocalReflections('sermon', day);
  expect(notes).toHaveLength(state === 'edited' ? 2 : 1);
  const copy = notes.find(item => item.id !== note.id)!;
  expect(copy.title).toBe('Original');
  const photoRef = JSON.parse(copy.content).blocks[0].uri;
  expect(photoRef).toMatch(/^journal-photo:\/\//);
  const leaf = photoRef.slice('journal-photo://'.length);
  expect(leaf).not.toBe(manifest.assets[0].assetId + '.png');
  expect(archive.restoreManagedPhotos).toHaveBeenCalledWith(previewId, 'f'.repeat(64), ['68', digest, leaf].join('\t'));
  expect(await compare()).toMatchObject({count: 0, groups: {matching: [{id: copy.id}]}});
  jest.mocked(archive.describeLocalPickerPhoto).mockImplementation(describe);
  const repeatRestore = () => restoreSavedSessionNote(document, manifest.snapshotId, 'copy', async () => {});
  const savedRows = new Map(rows);
  await expect(repeatRestore()).resolves.toMatchObject({added: false});
  expect(rows).toEqual(savedRows);
  await updateLocalReflection({...copy, title: 'My edited copy'});
  expect(await compare()).toMatchObject({count: 0, groups: {review: [{id: copy.id}]}});
  const editedRows = new Map(rows);
  await expect(repeatRestore()).resolves.toMatchObject({added: false, localConflict: true});
  expect(rows).toEqual(editedRows);
  expect(rows.get(key)).toBe(originalRecord);
  expect(archive.restoreManagedPhotos).toHaveBeenCalledTimes(1);
});

it('restores missing Session Notes with verified device photos and keeps the note intact on failure or retry', async () => {
  const day = '2026-11-25';
  const first = 'a'.repeat(64), second = 'b'.repeat(64);
  const sourceUris = ['file:///backup/first.png', 'file:///backup/second.png'];
  const localUris = ['journal-photo://first.png', 'journal-photo://second.png'];
  const blocks = [
    {id: 'photo2', kind: 'photo', uri: sourceUris[1], text: 'Replacement'},
    {id: 'text', kind: 'text', text: 'Between photos'},
    {id: 'photo1', kind: 'photo', uri: sourceUris[0], text: 'Original'},
  ];
  const entry = {id: 'missing', type: 'sermon' as const, sync_status: 'pending' as const, server_id: null, version: 3, selected_date: day, created_at: day + 'T12:00:00Z',
    updated_at: day + 'T12:00:00Z', content: JSON.stringify({title: 'Session', blocks})};
  const key = 'reflection_local:sermon:' + day + ':';
  const index = 'reflection_local_index:sermon:' + day;
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([]);
  const backup = await createJournalBackup(entry.created_at);
  backup.inventory.reflectionRecords.push(entry);
  backup.inventory.recordLocations.reflectionRecords.push({id: entry.id, key: key + entry.id});
  const manifest = await prepareJournalPhotoManifest(backup, async uri => '64:' + (uri === sourceUris[0] ? first : second));
  const json = JSON.stringify(manifest);
  const document = JSON.stringify({manifestByteLength: Buffer.byteLength(json), containerByteLength: 50000,
    photos: manifest.assets.map(asset => [asset.byteLength, asset.sha256])}) + '\n' + json;
  const localEntry = {...entry, id: 'existing', content: JSON.stringify({blocks:
    localUris.map(uri => ({kind: 'photo', uri}))})};
  const rows = new Map([[key + 'existing', JSON.stringify(localEntry)], [index, '["existing"]']]);
  jest.mocked(AsyncStorage.getAllKeys).mockImplementation(async () => Array.from(rows.keys()));
  jest.mocked(AsyncStorage.multiGet).mockImplementation(async keys => keys.map((k): [string, string | null] => [k, rows.get(k) ?? null]));
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async k => {rows.delete(k);});
  let interrupt = false;
  jest.mocked(AsyncStorage.multiSet).mockImplementation(async pairs => {
    for (const [k, v] of pairs) {
      rows.set(k, v);
      if (interrupt && k === key + entry.id) {interrupt = false; throw new Error('Interrupted note write');}
    }
  });
  require('react-native-keychain').getGenericPassword.mockResolvedValue({password: 'f'.repeat(64)});
  jest.mocked(archive.accessManagedPhoto).mockImplementation(async uri => uri.replace('journal-photo://', 'file:///local/'));
  const describe = jest.fn(async (uri: string) => '64:' + (uri.endsWith('/first.png') ? first : second));
  const compare = () => compareLocalSnapshotResult(document, describe);

  for (const markers of [{linked_account_id: 'different-account'}, {server_id: 'remote'}, {user_id: 'owner'}, {sync_status: 'synced'}]) {
    rows.set(key + 'existing', JSON.stringify({...localEntry, ...markers}));
    expect(await compare()).toMatchObject({held: 1, count: 0});
  }
  rows.set(key + 'existing', JSON.stringify(localEntry));
  for (const markers of [{server_id: 'remote'}, {linked_account_id: 'owner'}, {sync_status: 'error'}, {version: 1}]) {
    const restricted = JSON.parse(json);
    Object.assign(restricted.backup.inventory.reflectionRecords[0], markers);
    const manifestText = JSON.stringify(restricted);
    const evidence = JSON.parse(document.slice(0, document.indexOf('\n')));
    const result = await compareLocalSnapshotResult(JSON.stringify({...evidence, manifestByteLength: Buffer.byteLength(manifestText)}) +
      '\n' + manifestText, describe);
    expect(result).toMatchObject({held: 1, count: 0});
  }
  describe.mockResolvedValueOnce('64:' + 'c'.repeat(64));
  expect(await compare()).toMatchObject({held: 1, count: 0});
  const reviewed = await compare();
  expect(reviewed).toMatchObject({held: 0, count: 1});
  describe.mockResolvedValueOnce('64:' + 'c'.repeat(64));
  await expect(reviewed.confirm()).rejects.toThrow();
  expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
  const initial = new Map(rows);
  interrupt = true;
  await expect((await compare()).confirm()).rejects.toThrow();
  expect(rows).toEqual(initial);
  await (await compare()).confirm();
  const saved = JSON.parse(rows.get(key + entry.id)!);
  expect(saved.sync_status).toBe('local');
  expect(JSON.parse(saved.content)).toEqual({title: 'Session', blocks: [
    {...blocks[0], uri: localUris[1]}, blocks[1], {...blocks[2], uri: localUris[0]},
  ]});
  expect(JSON.parse(rows.get(index)!)).toEqual(['existing', 'missing']);
  expect(await compare()).toMatchObject({count: 0, groups: {matching: [{id: 'missing'}]}});
  expect(rows.get(key + 'existing')).toBe(initial.get(key + 'existing'));

  // A fresh destination has no matching photo. Comparison must be read-only.
  rows.clear();
  const portable = document.replace('{"manifestByteLength"', '{"mediaRestoreToken":"' + previewId + '","manifestByteLength"');
  const fresh = () => compareLocalSnapshotResult(portable, describe);
  expect(await fresh()).toMatchObject({count: 1, held: 0});
  expect(archive.restoreManagedPhotos).not.toHaveBeenCalled();
  jest.mocked(archive.restoreManagedPhotos).mockRejectedValueOnce(new Error('Interrupted import')).mockResolvedValue(true);
  await expect((await fresh()).confirm()).rejects.toThrow('Interrupted import');
  expect(rows.size).toBe(0);
  await (await fresh()).confirm();
  const refs = manifest.assets.map(asset => 'journal-photo://' + asset.assetId + '.png');
  expect(archive.restoreManagedPhotos).toHaveBeenCalledWith(previewId, 'f'.repeat(64),
    manifest.assets.map(asset => [asset.byteLength, asset.sha256, asset.assetId + '.png'].join('\t')).join('\n'));
  expect(JSON.parse(JSON.parse(rows.get(key + entry.id)!).content).blocks).toEqual([
    {...blocks[0], uri: refs[0]}, blocks[1], {...blocks[2], uri: refs[1]},
  ]);
  expect(JSON.parse(rows.get(index)!)).toEqual(['missing']);
});

it('keeps verification available after the file cannot be opened with the supplied code', async () => {
  jest.mocked(archive.openLocalSnapshot).mockRejectedValueOnce(new Error('Authentication failed'));
  render(<SampleLocalBackup />);
  fireEvent.press(screen.getByRole('button', {name: 'Restore from backup'}));
  const input = screen.getByLabelText('Backup recovery code');
  fireEvent.changeText(input, 'abcd');
  expect(screen.getByRole('button', {name: 'Choose backup file'})).toBeDisabled();
  fireEvent.changeText(input, '1'.repeat(32));
  fireEvent.press(screen.getByRole('button', {name: 'Choose backup file'}));
  await screen.findByText('Could not verify this journal backup. Check the file and recovery code.');
  expect(screen.queryByText('Your recovery code opened this backup.')).toBeNull();
  expect(screen.getByRole('button', {name: 'Choose backup file'})).toBeEnabled();
  fireEvent.press(screen.getByText('Cancel'));
  expect(screen.queryByLabelText('Backup recovery code')).toBeNull();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
});

it('distinguishes an empty backup from settings and older records held out of restore', async () => {
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([]);
  const backup = await createJournalBackup('2026-11-19T00:00:00Z');
  const preview = async () => {
    const manifest = JSON.stringify(await prepareJournalPhotoManifest(backup, jest.fn()));
    return JSON.stringify({photos: [], manifestByteLength: Buffer.byteLength(manifest),
      containerByteLength: Buffer.byteLength(manifest) + 1000}) + '\n' + manifest;
  };
  expect(inspectLocalSnapshotResult(await preview())).toMatchObject({records: 0, entrySections: [], fileOnlySections: [], photos: 0});
  backup.inventory.preferences.push({key: 'prefs:hapticsEnabled', value: true});
  backup.inventory.legacyAuthoredContent.reflectionLogs.push({key: 'reflection_log_old', value: {}});
  jest.mocked(archive.openLocalSnapshot).mockResolvedValueOnce(await preview());
  render(<SampleLocalBackup />);
  fireEvent.press(screen.getByText('Restore from backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), '1'.repeat(32));
  fireEvent.press(screen.getByText('Choose backup file'));
  await screen.findByText('This backup has no entries to restore.');
  fireEvent.press(screen.getByText('View backup details'));
  await screen.findByRole('header', {name: 'Saved in the file only'});
  expect(screen.getByText('Settings · 1')).toBeOnTheScreen();
  expect(screen.getByText('Older records · 1')).toBeOnTheScreen();
  expect(screen.queryByText('Check again')).toBeNull();
  expect(screen.getByText('Close')).toBeOnTheScreen();
});

it('pages through a large backup and returns to the first page when reopening a group', () => {
  const backupOnly = Array.from({length: 12}, (_, i) => ({
    id: String(i), device: [], reason: '', backup: {kind: 'Prayer', date: '2026-11-20', title: '',
      excerpt: 'Prayer number ' + (i + 1), photos: 0, deleted: false},
  }));
  render(<JournalBackupEntryReview groups={{backupOnly, review: [], matching: [], deviceOnly: [], backupOnlyDeletions: []}} />);
  fireEvent.press(screen.getByRole('button', {name: 'Only in backup · 12'}));
  expect(screen.getByText('Entries 1–5 of 12')).toBeOnTheScreen();
  expect(screen.queryByText('Prayer number 6')).toBeNull();
  fireEvent.press(screen.getByText('Next entries'));
  fireEvent.press(screen.getByText('Next entries'));
  expect(screen.getByText('Prayer number 12')).toBeOnTheScreen();
  expect(screen.queryByText('Next entries')).toBeNull();
  fireEvent.press(screen.getByText('Previous entries'));
  expect(screen.getByText('Entries 6–10 of 12')).toBeOnTheScreen();
  fireEvent.press(screen.getByText('Back to summary'));
  fireEvent.press(screen.getByText('Only in backup · 12'));
  expect(screen.getByText('Entries 1–5 of 12')).toBeOnTheScreen();
});

it('adds only confirmed missing local entries, keeps edits, and rejects a stale or partially written restore', async () => {
  const day = '2026-11-20';
  const date = day + 'T00:00:00Z';
  const base = {selected_date: day, created_at: date, updated_at: date, content: 'from backup'};
  const journalKey = (id: string) => 'journal_local:todo:' + day + ':' + id;
  const prayerKey = 'prayer_local:' + day + ':p';
  const index = 'journal_local_index:todo:' + day;
  const rows = new Map<string, string>([
    [journalKey('edit'), JSON.stringify({...base, id: 'edit', content_type: 'todo', content: 'device edit'})],
    [index, JSON.stringify(['edit'])],
    ['prefs:hapticsEnabled', 'false'],
  ]);
  const initial = new Map(rows);
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([]);
  const backup = await createJournalBackup(date);
  for (const id of ['edit', 'add', 'deleted', 'linked']) {
    backup.inventory.journalRecords.push({...base, id, content_type: 'todo', deleted: id === 'deleted',
      linked_account_id: id === 'linked' ? 'account' : null});
    backup.inventory.recordLocations.journalRecords.push({id, key: journalKey(id)});
  }
  backup.inventory.prayerRecords.push({...base, id: 'p', prayer_type: 'journal'});
  backup.inventory.recordLocations.prayerRecords.push({id: 'p', key: prayerKey});
  backup.inventory.preferences.push({key: 'prefs:hapticsEnabled', value: true});
  const manifest = JSON.stringify(await prepareJournalPhotoManifest(backup, jest.fn()));
  jest.mocked(archive.openLocalSnapshot).mockResolvedValue(JSON.stringify({photos: [], manifestByteLength: Buffer.byteLength(manifest),
    containerByteLength: Buffer.byteLength(manifest) + 1000}) + '\n' + manifest);
  jest.mocked(AsyncStorage.getAllKeys).mockImplementation(async () => Array.from(rows.keys()));
  jest.mocked(AsyncStorage.multiGet).mockImplementation(async keys => keys.map((k): [string, string | null] => [k, rows.get(k) ?? null]));
  let interrupt = false;
  jest.mocked(AsyncStorage.multiSet).mockImplementation(async pairs => {
    for (const [k, v] of pairs) {
      rows.set(k, v);
      if (interrupt && k === journalKey('add')) {interrupt = false; throw new Error('Interrupted');}
    }
  });
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async k => {rows.delete(k);});
  render(<SampleLocalBackup />);
  fireEvent.press(screen.getByText('Restore from backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), '1'.repeat(32));
  fireEvent.press(screen.getByText('Choose backup file'));
  await screen.findByText('Restore 2 items');
  expect(rows).toEqual(initial);
  fireEvent.press(screen.getByText('Close'));
  expect(rows).toEqual(initial);
  fireEvent.press(screen.getByText('Restore from backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), '1'.repeat(32));
  fireEvent.press(screen.getByText('Choose backup file'));
  const restore = await screen.findByText('Restore 2 items');
  rows.set(index, '["edit","later"]');
  fireEvent.press(restore);
  await screen.findByText(/Your journal changed/);
  expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
  const reviewed = new Map(rows);
  fireEvent.press(screen.getByText('Check again'));
  interrupt = true;
  fireEvent.press(await screen.findByText('Restore 2 items'));
  await screen.findByText(/Couldn’t finish restoring/);
  expect(rows).toEqual(reviewed);
  fireEvent.press(screen.getByText('Check again'));
  fireEvent.press(await screen.findByText('Restore 2 items'));
  await screen.findByText('Restored 2 items to your journal.');
  expect(rows.get(prayerKey)).toContain('from backup');
  expect(rows.get('prayer_local_index:' + day)).toBe('["p"]');
  expect(rows.get(journalKey('add'))).toContain('from backup');
  expect(rows.get(index)).toBe('["edit","later","add"]');
  expect(rows.get(journalKey('edit'))).toBe(initial.get(journalKey('edit')));
  expect(rows.get('prefs:hapticsEnabled')).toBe('false');
  expect(rows.size).toBe(initial.size + 3);
  fireEvent.press(screen.getByText('Restore from backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), '1'.repeat(32));
  fireEvent.press(screen.getByText('Choose backup file'));
  await screen.findByText('Already on this phone · 2');
  expect(screen.queryByText(/Restore \d+ items?$/)).toBeNull();
});

it('opens both restored images with the journal photo viewer and clears them when closed', async () => {
  jest.mocked(reopenPracticePhotoReflection).mockResolvedValue({
    content: 'Recovered reflection',
    photos: [{uri: 'data:image/png;base64,YQ==', caption: 'First caption'},
      {uri: 'data:image/png;base64,Yg==', caption: ''}],
  });
  openPracticeTools();
  fireEvent.press(screen.getByText('Open restored photo reflection'));
  await screen.findByText('Recovered reflection');
  expect(screen.getByText('First caption')).toBeOnTheScreen();
  const first = within(screen.getByRole('button', {name: 'Expand restored photo 1'})).UNSAFE_getByType(Image);
  const second = within(screen.getByRole('button', {name: 'Expand restored photo 2'})).UNSAFE_getByType(Image);
  expect(screen.queryByText(/Restored photo [12] loaded/)).toBeNull();
  fireEvent(first, 'load', {nativeEvent: {source: {width: 0, height: 0}}});
  expect(screen.getByText('Restored photo 1 could not be displayed')).toBeOnTheScreen();
  fireEvent(first, 'load', {nativeEvent: {source: {width: 4, height: 4}}});
  fireEvent.press(screen.getByRole('button', {name: 'Expand restored photo 1'}));
  expect(screen.getByRole('button', {name: 'Collapse restored photo 1'})).toBeOnTheScreen();
  fireEvent(second, 'error', {nativeEvent: {error: 'decode failed'}});
  expect(screen.getByText('Restored photo 1 loaded')).toBeOnTheScreen();
  expect(screen.getByText('Restored photo 2 could not be displayed')).toBeOnTheScreen();
  expect(screen.getByText('Photo unavailable')).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', {name: 'Retry photo'}));
  fireEvent.press(screen.getByRole('button', {name: 'Expand restored photo 2'}));
  expect(screen.getByRole('button', {name: 'Collapse restored photo 2'})).toBeOnTheScreen();
  expect(screen.queryByText('Restored photo 2 loaded')).toBeNull();
  const retried = within(screen.getByRole('button', {name: 'Collapse restored photo 2'})).UNSAFE_getByType(Image);
  fireEvent(retried, 'load', {nativeEvent: {source: {width: 32, height: 32}}});
  expect(screen.getByText('Restored photo 2 loaded')).toBeOnTheScreen();
  fireEvent.press(screen.getByText('Development backup tools'));
  expect(screen.queryByText('Restored photo 1 loaded')).toBeNull();
  expect(screen.queryByText('Recovered reflection')).toBeNull();
});

it('transports Session Note content blocks and holds older archives with device-only photo references', async () => {
  const day = '2026-11-25';
  const key = 'reflection_local:sermon:' + day + ':session';
  const blocks = [{kind: 'text', id: 'first', text: 'Before'}, {kind: 'photo', id: 'replacement', text: 'Caption', uri: 'file:///replacement.png'},
    {kind: 'text', id: 'last', text: 'After'}];
  const content = {format: 'sermon_notes_v1', blocks};
  const value = JSON.stringify({id: 'session', type: 'sermon', content: JSON.stringify(content),
    created_at: day + 'T12:00:00Z', updated_at: day + 'T12:00:00Z', selected_date: day});
  jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([key]);
  jest.mocked(AsyncStorage.multiGet).mockResolvedValue([[key, value]]);
  const backup = await createJournalBackup();
  const digest = 'c'.repeat(64);
  const describe = jest.fn().mockResolvedValue('42:' + digest);
  const manifest = await prepareJournalPhotoManifest(backup, describe);
  expect(manifest.assets).toHaveLength(1);
  expect(manifest.assets[0]).toMatchObject({ownerRecordId: 'session', byteLength: 42, sha256: digest});
  expect(JSON.stringify(manifest)).not.toContain('file:///');
  const second = await prepareJournalPhotoManifest(backup, describe);
  expect(reviewJournalBackupEntries(manifest, second).matching[0]?.backup?.photos).toBe(1);
  const document = (candidate: typeof manifest) => {
    const json = JSON.stringify(candidate);
    return JSON.stringify({photos: candidate.assets.map(asset => [asset.byteLength, asset.sha256]),
      manifestByteLength: Buffer.byteLength(json), containerByteLength: 50000}) + '\n' + json;
  };
  const file = 'photo-' + 'f'.repeat(32);
  const staged = planStagedLocalSnapshot(document(manifest), [{file, byteLength: 42, sha256: digest}]);
  const record = staged.operations.find(op => op.key === key)!;
  expect(JSON.parse(JSON.parse(record.value).content)).toEqual({...content, blocks: [blocks[0],
    {...blocks[1], uri: 'objects/' + file}, blocks[2]]});
  const legacy = {...manifest, backup, assets: [], totals: {...manifest.totals, assets: 0, assetBytes: 0}};
  expect(() => inspectLocalSnapshotResult(document(legacy))).toThrow('Unrecognized archive photo reference');
});

function useRestoreTestStorage() {
  const rows = new Map<string, string>();
  jest.mocked(AsyncStorage.getAllKeys).mockImplementation(async () => Array.from(rows.keys()));
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => rows.get(key) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {rows.set(key, value);});
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async key => {rows.delete(key);});
  jest.mocked(AsyncStorage.multiGet).mockImplementation(async keys => keys.map((key): [string, string | null] => [key, rows.get(key) ?? null]));
  let interruptAt = '';
  jest.mocked(AsyncStorage.multiSet).mockImplementation(async pairs => {
    for (const [key, value] of pairs) {
      rows.set(key, value);
      if (key === interruptAt) {interruptAt = ''; throw new Error('Interrupted');}
    }
  });
  return {rows, interruptWriteAt: (key: string) => {interruptAt = key;}};
}

it('restores a Bible study and reopens its linked writing through the regular Bible Study reader', async () => {
  const {createBibleStudySession, createEmptyBibleStudyContent, saveBibleStudyContent, saveBibleStudyPrayer,
    getBibleStudySession, getActiveBibleStudySession, loadBibleStudyContent, completeBibleStudySession} = require('../../storage/bibleStudyStorage') as typeof import('../../storage/bibleStudyStorage');
  const {getLocalPrayer} = require('../../storage/prayerStorage') as typeof import('../../storage/prayerStorage');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const day = '2026-11-25';
  const study = await createBibleStudySession({reference: 'John 1'}, day);
  const content = createEmptyBibleStudyContent();
  content.observation.text = 'The light shines';
  await saveBibleStudyContent(study, content);
  const saved = await saveBibleStudyPrayer(study, 'Thank you for today', true);
  const original = await createJournalBackup(day + 'T12:00:00Z');
  const describe = jest.fn();
  const makeDocument = async (backup = original) => {
    const manifest = JSON.stringify(await prepareJournalPhotoManifest(backup, describe));
    return JSON.stringify({photos: [], manifestByteLength: Buffer.byteLength(manifest),
      containerByteLength: Buffer.byteLength(manifest) + 1000}) + '\n' + manifest;
  };
  const document = await makeDocument();
  expect(inspectLocalSnapshotResult(document).entrySections).toContainEqual(['Bible studies', 1]);
  const compare = () => compareLocalSnapshotResult(document, describe);
  const sessionKey = 'bible_study_session:' + study.id;
  const prayerKey = original.inventory.recordLocations.prayerRecords[0].key;
  const prayer = JSON.parse(rows.get(prayerKey)!);
  rows.clear();

  const first = await compare();
  expect(first).toMatchObject({count: 3, held: 0});
  interruptWriteAt(sessionKey);
  await expect(first.confirm()).rejects.toThrow();
  expect(rows.size).toBe(0);
  await (await compare()).confirm();
  const restored = await getBibleStudySession(study.id);
  expect(restored).toEqual(saved);
  expect(await loadBibleStudyContent(restored!)).toEqual(content);
  expect((await getActiveBibleStudySession(day))?.id).toBe(study.id);
  expect((await getLocalPrayer(restored!.prayer_ref!.local_id, day))?.content).toBe(prayer.content);
  expect((await compare()).groups.matching).toHaveLength(3);

  rows.set(sessionKey, JSON.stringify({...saved, current_stage: 'read'}));
  expect((await compare()).groups.review).toEqual([expect.objectContaining({id: study.id})]);
  rows.delete(sessionKey);
  const ready = await compare();
  expect(ready.count).toBe(1);
  for (const change of [{content: 'Newer prayer'}, {deleted: true}]) {
    const modified = JSON.stringify({...prayer, ...change});
    rows.set(prayerKey, modified);
    expect(await compare()).toMatchObject({count: 0, held: 1});
    expect(rows.get(prayerKey)).toBe(modified);
  }
  await expect(ready.confirm()).rejects.toThrow(/changed/);
  expect(rows.has(sessionKey)).toBe(false);
  rows.clear();
  original.inventory.prayerRecords[0].linked_account_id = 'linked';
  expect(await compareLocalSnapshotResult(await makeDocument(), describe)).toMatchObject({count: 1, held: 2});
  original.inventory.prayerRecords.length = 0;
  original.inventory.recordLocations.prayerRecords.length = 0;
  expect(await compareLocalSnapshotResult(await makeDocument(), describe)).toMatchObject({count: 1, held: 1});
  delete original.inventory.bibleStudySessions[0].prayer_ref;
  const withoutPrayer = await compareLocalSnapshotResult(await makeDocument(), describe);
  expect(withoutPrayer).toMatchObject({count: 2, held: 0});
  rows.set('bible_study_latest_session', 'another-study');
  const withCurrentChoice = await compareLocalSnapshotResult(await makeDocument(), describe);
  await withCurrentChoice.confirm();
  expect(rows.get('bible_study_latest_session')).toBe('another-study');
  const unfinished = await getBibleStudySession(study.id);
  expect(unfinished?.prayer_ref).toBeUndefined();

  await completeBibleStudySession(unfinished!, content);
  const completedBackup = await createJournalBackup(day + 'T13:00:00Z');
  const completed = await makeDocument(completedBackup);
  rows.clear();
  await (await compareLocalSnapshotResult(completed, describe)).confirm();
  const {getSavedBibleStudyReflections} = require('../../storage/bibleStudyMomentsStorage') as typeof import('../../storage/bibleStudyMomentsStorage');
  expect(await getSavedBibleStudyReflections()).toEqual([expect.objectContaining({id: study.reflection_ref!.local_id})]);
  expect(await getActiveBibleStudySession(day)).toBeNull();
});

it('restores completed and unfinished routines with their writing and preserves competing device progress', async () => {
  const {saveRoutineState, getRoutineState, getAllRoutineStates} = require('../../storage/routineStateStorage') as typeof import('../../storage/routineStateStorage');
  const {createLocalJournalEntry, getLocalJournalEntry} = require('../../storage/journalStorage') as typeof import('../../storage/journalStorage');
  const {createLocalPrayer, getLocalPrayer} = require('../../storage/prayerStorage') as typeof import('../../storage/prayerStorage');
  const {createLocalReflection, getLocalReflection} = require('../../storage/reflectionStorage') as typeof import('../../storage/reflectionStorage');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const day = '2026-11-26';
  const todos = await Promise.all(['Walk', 'Read'].map(content => createLocalJournalEntry({
    content_type: 'todo', selected_date: day, content,
  })));
  const links = todos.map(entry => ({domain: 'journal' as const, content_type: 'todo', local_id: entry.id}));
  const morning = await saveRoutineState('morning', day, {
    completed: true, completed_steps: ['todos'], content_refs: {todos: links},
  });
  const prayer = await createLocalPrayer({selected_date: day, prayer_type: 'journal', content: 'Evening thanks'});
  const reflection = await createLocalReflection({selected_date: day, type: 'scripture', content: 'Evening wisdom'});
  const evening = await saveRoutineState('evening', day, {completed_steps: ['wisdom'], content_refs: {
    wisdom: {domain: 'reflection', content_type: 'scripture', local_id: reflection.id},
    prayer: {domain: 'prayer', local_id: prayer.id},
  }});
  const backup = await createJournalBackup(day + 'T12:00:00Z');
  const describe = jest.fn();
  async function compareBackup() {
    const manifest = JSON.stringify(await prepareJournalPhotoManifest(backup, describe));
    const size = Buffer.byteLength(manifest);
    const document = JSON.stringify({photos: [], manifestByteLength: size, containerByteLength: size + 1000}) + '\n' + manifest;
    expect(inspectLocalSnapshotResult(document).entrySections).toContainEqual(['Routine progress', 2]);
    return compareLocalSnapshotResult(document, describe);
  }
  const morningKey = 'routine_state:morning:' + day;
  rows.clear();
  const first = await compareBackup();
  expect(first).toMatchObject({count: 6, held: 0});
  expect(rows.size).toBe(0);
  interruptWriteAt(morningKey);
  await expect(first.confirm()).rejects.toThrow();
  expect(rows.size).toBe(0);
  await (await compareBackup()).confirm();
  expect(await getRoutineState('morning', day)).toEqual(morning);
  expect(await getRoutineState('evening', day)).toEqual(evening);
  expect(await getAllRoutineStates()).toHaveLength(2);
  for (const todo of todos) {
    expect((await getLocalJournalEntry(todo.id, 'todo', day))?.content).toBe(todo.content);
  }
  expect((await getLocalReflection(reflection.id, 'scripture', day))?.content).toBe(reflection.content);
  expect((await getLocalPrayer(prayer.id, day))?.content).toBe(prayer.content);
  const repeat = await compareBackup();
  expect(repeat.count).toBe(0);
  expect(repeat.groups.matching).toHaveLength(6);
  const savedMorning = backup.inventory.routineStates.find(state => state.id === morning.id)!;
  rows.delete(morningKey);
  const ready = await compareBackup();
  expect(ready.count).toBe(1);
  const competing = await saveRoutineState('morning', day, {completed_steps: ['carry']});
  await expect(ready.confirm()).rejects.toThrow(/changed/);
  expect((await compareBackup()).groups.review.map(item => item.id)).toEqual([morning.id]);
  expect(await getRoutineState('morning', day)).toEqual(competing);
  rows.delete(morningKey);
  for (const ref of [
    {...links[0], local_id: 'missing'}, {...links[0], domain: 'prayer' as const}, {...links[0], content_type: 'gratitude'},
  ]) {
    savedMorning.content_refs = {todos: [links[1], ref]};
    expect(await compareBackup()).toMatchObject({count: 0, held: 1});
  }
  savedMorning.content_refs = {};
  expect((await compareBackup()).count).toBe(1);
  const priorDay = '2026-11-25';
  const otherKey = 'routine_state:morning:' + priorDay;
  rows.set(otherKey, JSON.stringify({...morning, selected_date: priorDay}));
  const moved = await compareBackup();
  expect(moved.count).toBe(0);
  expect(moved.groups.review[0]?.id).toBe(morning.id);
  rows.delete(otherKey);
  savedMorning.content_refs = {todo: links[0]};
  const key = backup.inventory.recordLocations.journalRecords.find(loc => loc.id === links[0].local_id)!.key;
  const original = JSON.parse(rows.get(key)!);
  for (const change of [{content: 'Changed locally'}, {deleted: true}]) {
    rows.set(key, JSON.stringify({...original, ...change}));
    expect(await compareBackup()).toMatchObject({count: 0, held: 1});
  }
  rows.delete(key);
  backup.inventory.journalRecords.find(entry => entry.id === links[0].local_id)!.linked_account_id = 'linked';
  expect(await compareBackup()).toMatchObject({count: 0, held: 2});
});

async function savedBackupDocument() {
  const backup = await createJournalBackup('2026-11-26T12:00:00Z');
  const manifest = JSON.stringify(await prepareJournalPhotoManifest(backup, jest.fn()));
  const size = Buffer.byteLength(manifest);
  return JSON.stringify({photos: [], manifestByteLength: size, containerByteLength: size + 1000}) + '\n' + manifest;
}

it('restores all five Review types, their indexes and linked writing after an interrupted confirmation', async () => {
  const {getOrCreateLocalReviewForPeriod, completeLocalReview, getLocalReviewForPeriod, getLocalReviewsByType} =
    require('../../storage/reviewStorage') as typeof import('../../storage/reviewStorage');
  const {createLocalPrayer} = require('../../storage/prayerStorage') as typeof import('../../storage/prayerStorage');
  const {createLocalReflection} = require('../../storage/reflectionStorage') as typeof import('../../storage/reflectionStorage');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const day = '2026-11-26';
  const prayer = await createLocalPrayer({selected_date: day, prayer_type: 'journal', content: 'A quiet morning'});
  const reflection = await createLocalReflection({selected_date: day, type: 'scripture', content: 'Words I remembered'});
  const event = 'prayer-review:answer_recorded:' + prayer.id + ':answer-1:' + day;
  const stored = [];
  for (const type of ['weekly', 'monthly', 'quarterly', 'year_end', 'begin_year'] as const) {
    const review = await getOrCreateLocalReviewForPeriod({type, periodStart: '2026-11-01', periodEnd: day,
      lastStageKey: 'remembered', answers: {remember: 'My words'}, memorableItems: [
        {kind: 'scripture', selectedDate: day, id: reflection.id},
        {kind: 'prayer', selectedDate: day, id: event},
      ]});
    stored.push(type === 'weekly' ? await completeLocalReview(review, review.answers, review.memorableItems, [
      {id: event, eventType: 'answer_recorded', prayerId: prayer.id, eventDate: day, title: 'Answer', subtitle: '', text: 'Saved details'},
    ]) : review);
  }
  const document = await savedBackupDocument();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  expect(inspectLocalSnapshotResult(document).entrySections).toContainEqual(['Reviews', 5]);
  rows.clear();
  const prior = await getOrCreateLocalReviewForPeriod({type: 'weekly', periodStart: '2026-10-01', periodEnd: '2026-10-07'});
  const before = new Map(rows);
  const first = await compare();
  expect(first).toMatchObject({count: 7, held: 0});
  interruptWriteAt('review_local_index:weekly');
  await expect(first.confirm()).rejects.toThrow();
  expect(rows).toEqual(before);
  await (await compare()).confirm();
  for (const review of stored) {
    expect(await getLocalReviewForPeriod(review.type, review.periodStart, review.periodEnd)).toEqual(review);
  }
  expect(await getLocalReviewsByType('weekly')).toHaveLength(2);
  expect(JSON.parse(rows.get('review_local_index:weekly')!)).toEqual([prior.id, stored[0].id]);
  const repeat = await compare();
  expect(repeat.count).toBe(0);
  expect(repeat.groups.matching).toHaveLength(7);
});

it('protects edits and competing Reviews, and skips a Review when its linked entry cannot be recovered', async () => {
  const {getOrCreateLocalReviewForPeriod, updateLocalReview, deleteLocalReview, getLocalReviewForPeriod, createLocalReview} =
    require('../../storage/reviewStorage') as typeof import('../../storage/reviewStorage');
  const {createLocalReflection} = require('../../storage/reflectionStorage') as typeof import('../../storage/reflectionStorage');
  const {rows} = useRestoreTestStorage();
  const day = '2026-11-26';
  const reflection = await createLocalReflection({selected_date: day, type: 'scripture', content: 'Remember this'});
  const period = {type: 'weekly' as const, periodStart: '2026-11-23', periodEnd: '2026-11-29'};
  const original = await getOrCreateLocalReviewForPeriod({...period, answers: {sunday: 'Archived words'},
    memorableItems: [{kind: 'scripture', id: reflection.id, selectedDate: day}]});
  const document = await savedBackupDocument();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  rows.delete('review_local_index:weekly');
  expect((await compare()).groups.review.map(item => item.id)).toEqual([original.id]);
  rows.set('review_local_index:weekly', JSON.stringify([original.id]));
  const edited = await updateLocalReview({...original, answers: {sunday: 'New words'}});
  expect((await compare()).groups.review.map(item => item.id)).toEqual([original.id]);
  expect(await getLocalReviewForPeriod(period.type, period.periodStart, period.periodEnd)).toEqual(edited);
  await deleteLocalReview('weekly', original.id);
  const preview = await compare();
  expect(preview.count).toBe(1);
  const competing = await getOrCreateLocalReviewForPeriod(period);
  await expect(preview.confirm()).rejects.toThrow(/changed/);
  const conflict = await compare();
  expect(conflict.count).toBe(0);
  expect(conflict.groups.review.map(item => item.id)).toEqual([original.id]);
  expect(await getLocalReviewForPeriod(period.type, period.periodStart, period.periodEnd)).toEqual(competing);
  const duplicate = await createLocalReview({...period, answers: {}, memorableItems: []});
  const duplicatesDocument = await savedBackupDocument();
  rows.clear();
  const duplicates = await compareLocalSnapshotResult(duplicatesDocument, jest.fn());
  expect(duplicates).toMatchObject({count: 1, held: 2});
  await duplicates.confirm();
  expect(rows.has('review_local:weekly:' + duplicate.id)).toBe(false);
  const key = Array.from(rows.keys()).find(k => k.startsWith('reflection_local:'))!;
  for (const change of [{content: 'Different writing'}, {deleted: true}, {linked_account_id: 'another-account'}]) {
    rows.set(key, JSON.stringify({...reflection, ...change}));
    expect(await compare()).toMatchObject({count: 0, held: 1});
  }
  rows.clear();
  await createLocalReview({...period, answers: {}, memorableItems: [{kind: 'scripture', id: 'absent', selectedDate: day}]});
  const missingDocument = await savedBackupDocument();
  rows.clear();
  expect(await compareLocalSnapshotResult(missingDocument, jest.fn())).toMatchObject({count: 0, held: 1});
});

it('restores four standalone prayer draft formats and preserves their saved editor data', async () => {
  const {savePrayerDraft, getPrayerDraft, getPrayerDraftKey, getLatestPrayerDraft} = require('../../storage/prayerDraftStorage') as typeof import('../../storage/prayerDraftStorage');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const day = '2026-11-26';
  const drafts = [];
  const examples = [
    ['acts', {currentStep: 2, prayerTexts: {confession: 'I am sorry', thanksgiving: 'Thank you'}}],
    ['open', {currentStep: 2, openPrayerText: 'A quiet prayer', openPrayerTrackAnswered: false}],
    ['prayer-request', {currentStep: 2, personName: 'Jo', prayerNeed: 'Rest', trackAnswered: true}],
    ['pray-for-someone', {currentStep: 3, personName: 'May', prayerText: 'Give her peace', trackAnswered: false}],
  ] as const;
  for (const [type, data] of examples) {
    drafts.push(await savePrayerDraft({key: getPrayerDraftKey(type, day), type, selectedDate: day, data}));
  }
  const document = await savedBackupDocument();
  expect(inspectLocalSnapshotResult(document).entrySections).toContainEqual(['Prayer drafts', 4]);
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  const first = await compare();
  expect(first).toMatchObject({count: 4, held: 0});
  interruptWriteAt(drafts[1].key);
  await expect(first.confirm()).rejects.toThrow();
  expect(rows.size).toBe(0);
  await (await compare()).confirm();
  for (const draft of drafts) {expect(await getPrayerDraft(draft.key)).toEqual(draft);}
  expect(drafts).toContainEqual(await getLatestPrayerDraft());
  const repeat = await compare();
  expect(repeat.count).toBe(0);
  expect(repeat.groups.matching).toHaveLength(4);
});

it('copies four kinds of activity writing into standalone editors only after the user opts in and confirms', async () => {
  const {savePrayerDraft, getPrayerDraft, getPrayerDraftKey} = require('../../storage/prayerDraftStorage') as typeof import('../../storage/prayerDraftStorage');
  const {rows} = useRestoreTestStorage();
  const day = '2026-11-27';
  const examples = [
    ['acts', {currentStep: 2, prayerTexts: {confession: 'Practice confession'}, supplicationTrackAnswered: false}],
    ['open', {currentStep: 2, openPrayerText: 'Practice writing', openPrayerTrackAnswered: false}],
    ['prayer-request', {currentStep: 2, personName: 'Jo', prayerNeed: 'Rest', trackAnswered: true}],
    ['pray-for-someone', {currentStep: 3, personName: 'May', prayerText: 'Give her peace', trackAnswered: false}],
  ] as const;
  for (const [type, data] of examples) {
    await savePrayerDraft({key: getPrayerDraftKey(type, day, 'activity-1'), selectedDate: day, type,
      data: {...data, playbookId: 'old-playbook'}});
  }
  const document = await savedBackupDocument();
  jest.mocked(archive.openLocalSnapshot).mockResolvedValue(document);
  rows.clear();
  render(<SampleLocalBackup />);
  fireEvent.press(screen.getByText('Restore from backup'));
  fireEvent.changeText(screen.getByLabelText('Backup recovery code'), '1'.repeat(32));
  fireEvent.press(screen.getByText('Choose backup file'));
  const option = () => screen.findByRole('checkbox', {name: /Save activity prayers as separate drafts/});
  const checkbox = await option();
  expect(checkbox).not.toBeChecked();
  expect(screen.queryByText('Restore 4 items')).toBeNull();
  fireEvent.press(checkbox);
  await screen.findByText('Restore 4 items');
  fireEvent.press(await option());
  await screen.findByText(/Skipped items · 4/);
  expect(rows.size).toBe(0);
  fireEvent.press(await option());
  expect(rows.size).toBe(0);
  fireEvent.press(await screen.findByText('Restore 4 items'));
  await screen.findByText('Restored 4 items to your journal.');
  for (const [type, data] of examples) {
    expect((await getPrayerDraft(getPrayerDraftKey(type, day)))?.data).toEqual(data);
    expect(await getPrayerDraft(getPrayerDraftKey(type, day, 'activity-1'))).toBeNull();
  }
  expect(await compareLocalSnapshotResult(document, jest.fn(), true)).toMatchObject({count: 0, availableActivityCopies: 0});
});

it('holds conflicting activity drafts and protects later edits and interrupted standalone copies', async () => {
  const {savePrayerDraft, getPrayerDraftKey, getPrayerDraft} = require('../../storage/prayerDraftStorage') as typeof import('../../storage/prayerDraftStorage');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const day = '2026-11-27';
  async function write(date: string, activity?: string) {
    return savePrayerDraft({key: getPrayerDraftKey('open', date, activity), type: 'open', selectedDate: date,
      data: {openPrayerText: activity ?? 'Standalone writing'}});
  }
  await write(day, 'first');
  await write('2026-11-26', 'second');
  await write('2026-11-26', 'third');
  await write('2026-11-25', 'fourth');
  await write('2026-11-25');
  const document = await savedBackupDocument();
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn(), true);
  const first = await compare();
  expect(first).toMatchObject({count: 2, availableActivityCopies: 1, held: 3});
  const existing = await write(day);
  await expect(first.confirm()).rejects.toThrow(/changed/);
  expect(await getPrayerDraft(existing.key)).toEqual(existing);
  rows.clear();
  interruptWriteAt(getPrayerDraftKey('open', day));
  await expect((await compare()).confirm()).rejects.toThrow();
  expect(rows.size).toBe(0);
  await (await compare()).confirm();
  expect(await getPrayerDraft(getPrayerDraftKey('open', '2026-11-26'))).toBeNull();
  expect((await getPrayerDraft(getPrayerDraftKey('open', '2026-11-25')))?.data.openPrayerText).toBe('Standalone writing');
});

it('protects a prayer draft written after preview and holds linked and unreadable drafts', async () => {
  const {savePrayerDraft, getPrayerDraftKey, getPrayerDraft} = require('../../storage/prayerDraftStorage') as typeof import('../../storage/prayerDraftStorage');
  const {rows} = useRestoreTestStorage();
  const selectedDate = '2026-11-26';
  const draft = {key: getPrayerDraftKey('open', selectedDate), selectedDate, type: 'open' as const, data: {openPrayerText: 'From the file'}};
  await savePrayerDraft(draft);
  await savePrayerDraft({...draft, key: getPrayerDraftKey('open', selectedDate, 'activity-1')});
  await savePrayerDraft({...draft, type: 'prayer-editor', key: getPrayerDraftKey('prayer-editor', selectedDate, 'request-1'),
    data: {modalPrayerRequest: 'Reply'}});
  await savePrayerDraft({...draft, type: 'acts', key: getPrayerDraftKey('acts', selectedDate), data: {prayerTexts: {confession: 123}}});
  const document = await savedBackupDocument();
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  const first = await compare();
  expect(first).toMatchObject({count: 1, held: 3});
  const edited = await savePrayerDraft({...draft, data: {openPrayerText: 'New writing'}});
  await expect(first.confirm()).rejects.toThrow(/changed/);
  await savePrayerDraft({...draft, selectedDate: '2026-11-25', key: getPrayerDraftKey('open', '2026-11-25')});
  const again = await compare();
  expect(again).toMatchObject({count: 0, held: 3});
  expect(again.groups.review).toMatchObject([{id: draft.key, backup: {excerpt: 'From the file'}, device: [{excerpt: 'New writing'}]}]);
  expect(again.groups.deviceOnly).toHaveLength(1);
  expect(await getPrayerDraft(draft.key)).toEqual(edited);
});

it('reopens a recovered Open Prayer in its regular text field and saves continued writing', async () => {
  jest.doMock('../../context/IndustryStandardAuthContext', () => ({useAuth: () => ({user: null})}));
  jest.doMock('../../services/hooks/usePrayerData', () => ({
    useCreatePrayer: () => ({}), useUpdatePrayer: () => ({}), useDeletePrayer: () => ({}), useMarkPrayerRequestPrayed: () => ({}),
    useMarkSupplicationAnswered: () => ({}), useACTSPrayerData: () => ({}),
  }));
  jest.doMock('@tanstack/react-query', () => ({useQueryClient: () => ({})}));
  jest.doMock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({left: 0, right: 0, top: 0, bottom: 0})}));
  jest.doMock('../../components/NewSuccessModal', () => () => null);
  jest.doMock('../../components/prayer/PrayerNeedPicker', () => () => null);
  jest.doMock('../../utils/analytics', () => ({analytics: {}}));
  jest.doMock('../../services/faithfulRhythmService', () => ({}));
  const Editor = require('../../screens/PrayerJournalWalkthroughScreen').default;
  const {savePrayerDraft, getPrayerDraftKey, getLatestPrayerDraft, getPrayerDraft} = require('../../storage/prayerDraftStorage') as typeof import('../../storage/prayerDraftStorage');
  const {rows} = useRestoreTestStorage();
  const day = '2026-11-26';
  const key = getPrayerDraftKey('open', day);
  await savePrayerDraft({key: getPrayerDraftKey('open', day, 'activity-1'), type: 'open', selectedDate: day, data: {currentStep: 2, openPrayerText: 'Remember this moment'}});
  const document = await savedBackupDocument();
  rows.clear();
  await (await compareLocalSnapshotResult(document, jest.fn(), true)).confirm();
  const draft = await getLatestPrayerDraft();
  render(<Editor navigation={{}} route={{params: {selectedDate: draft?.selectedDate, initialPrayerType: draft?.type, showDescription: false}}} />);
  const input = await screen.findByDisplayValue('Remember this moment');
  fireEvent.changeText(input, 'Remember this moment and the people here');
  await waitFor(async () => expect((await getPrayerDraft(key))?.data.openPrayerText).toBe('Remember this moment and the people here'), {timeout: 3500});
});

it.each(['list', 'details'])('restores the request and its unfinished response from the %s editor', async source => {
  const {PrayerApi} = require('../../services/api/prayerApi') as typeof import('../../services/api/prayerApi');
  const {savePrayerDraft, getPrayerDraft, getPrayerDraftKey} = require('../../storage/prayerDraftStorage') as typeof import('../../storage/prayerDraftStorage');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const selectedDate = '2026-11-27';
  const request = await PrayerApi.createPrayer({content: 'Practice request', person_name: 'Sam', selected_date: selectedDate,
    prayer_type: 'people', is_prayer_request: true});
  const key = getPrayerDraftKey('prayer-editor', selectedDate, request.id);
  const prayerRequest = source === 'details' ? request : {id: request.id, content: request.content, person_name: 'Sam',
    selected_date: selectedDate, user_id: 'local'};
  const draft = await savePrayerDraft({key, type: 'prayer-editor', selectedDate,
    data: {modalPrayerRequest: 'My unfinished response', prayerRequest}});
  const document = await savedBackupDocument();
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  const first = await compare();
  expect(first).toMatchObject({count: 2, held: 0});
  interruptWriteAt(key);
  await expect(first.confirm()).rejects.toThrow();
  expect(rows.size).toBe(0);
  await (await compare()).confirm();
  expect((await PrayerApi.getPrayers('local', selectedDate))[0]).toEqual(request);
  expect(await getPrayerDraft(key)).toEqual(draft);
  expect((await compare()).groups.matching).toHaveLength(2);
  await AsyncStorage.removeItem(key);
  const replyOnly = await compare();
  expect(replyOnly).toMatchObject({count: 1, held: 0});
  await replyOnly.confirm();
  jest.doMock('../../context/IndustryStandardAuthContext', () => ({useAuth: () => ({user: null})}));
  jest.doMock('../../services/hooks/usePrayerData', () => ({
    useCreatePrayer: () => ({}), useMarkPrayerRequestPrayed: () => ({}), useUpdatePrayer: () => ({}),
  }));
  jest.doMock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({left: 0, right: 0, top: 0, bottom: 0})}));
  const Editor = require('../../screens/PrayerEditorScreen').default;
  const recovered = await getPrayerDraft(key);
  render(<Editor navigation={{}} route={{params: {prayerRequest: recovered!.data.prayerRequest}}} />);
  const input = await screen.findByDisplayValue('My unfinished response');
  expect(screen.getByText('Practice request')).toBeOnTheScreen();
  fireEvent.changeText(input, 'Continuing the same response');
  await waitFor(async () => expect((await getPrayerDraft(key))?.data.modalPrayerRequest).toBe('Continuing the same response'), {timeout: 3000});
}, 15000);

it('holds an unverifiable response and preserves changes to the original request after comparison', async () => {
  const {createLocalPrayer} = require('../../storage/prayerStorage') as typeof import('../../storage/prayerStorage');
  const {savePrayerDraft, getPrayerDraftKey} = require('../../storage/prayerDraftStorage') as typeof import('../../storage/prayerDraftStorage');
  const {rows} = useRestoreTestStorage();
  const selectedDate = '2026-11-27';
  const request = await createLocalPrayer({prayer_type: 'people', is_prayer_request: true, content: 'Practice request', selected_date: selectedDate});
  const requestKey = 'prayer_local:' + selectedDate + ':' + request.id;
  const key = getPrayerDraftKey('prayer-editor', selectedDate, request.id);
  const snapshot = {id: request.id, content: request.content, selected_date: selectedDate, person_name: ''};
  const save = (prayerRequest: object) => savePrayerDraft({key, type: 'prayer-editor', selectedDate,
    data: {modalPrayerRequest: 'Practice response', prayerRequest}});
  for (const altered of [{content: 'Different request'}, {user_id: 'another-account'}, {id: 'another-request'},
    {selected_date: '2026-11-26'}, {metadata: {original_request_id: 'other'}}]) {
    await save({...snapshot, ...altered});
    const document = await savedBackupDocument();
    rows.delete(key);
    expect(await compareLocalSnapshotResult(document, jest.fn())).toMatchObject({count: 0, held: 1});
  }
  await save(snapshot);
  const document = await savedBackupDocument();
  rows.delete(key);
  const preview = await compareLocalSnapshotResult(document, jest.fn());
  rows.set(requestKey, JSON.stringify({...request, content: 'New writing on device'}));
  await expect(preview.confirm()).rejects.toThrow(/changed/);
  expect(await compareLocalSnapshotResult(document, jest.fn())).toMatchObject({count: 0, held: 1});
  expect(rows.has(key)).toBe(false);
});

it('keeps a response in the archive when its local request cannot be restored', async () => {
  const {createLocalPrayer} = require('../../storage/prayerStorage') as typeof import('../../storage/prayerStorage');
  const {savePrayerDraft, getPrayerDraftKey} = require('../../storage/prayerDraftStorage') as typeof import('../../storage/prayerDraftStorage');
  const {rows} = useRestoreTestStorage();
  const selectedDate = '2026-11-27';
  const request = await createLocalPrayer({prayer_type: 'people', is_prayer_request: true, content: 'Practice request', selected_date: selectedDate});
  const requestKey = 'prayer_local:' + selectedDate + ':' + request.id;
  for (const parent of [undefined, {...request, deleted: true}, {...request, linked_account_id: 'other-account'},
    {...request, is_prayer_request: false}]) {
    rows.clear();
    if (parent) {rows.set(requestKey, JSON.stringify(parent));}
    const key = getPrayerDraftKey('prayer-editor', selectedDate, request.id);
    await savePrayerDraft({key, type: 'prayer-editor', selectedDate,
      data: {modalPrayerRequest: 'Practice response', prayerRequest: parent ?? request}});
    const document = await savedBackupDocument();
    rows.clear();
    const preview = await compareLocalSnapshotResult(document, jest.fn());
    expect(preview.groups.backupOnly.find(item => item.id === key)?.reason).toBe('This response needs its original local prayer request.');
    if (preview.count) {await preview.confirm();}
    expect(rows.has(key)).toBe(false);
  }
});

const guidedDraft = {
  format: 'guided_reflection_v1' as const, pathId: 'something-bothering-me', pathTitle: 'Something is bothering me',
  entryTitle: 'A quiet conversation', completed: false, currentStepId: 'look-clearly',
  answers: [
    {stepId: 'name-it', text: 'We talked', notes: []},
    {stepId: 'look-clearly', fields: {facts: 'We made time'}, notes: [{id: 'question', kind: 'text' as const, text: 'My next thought'}]},
  ],
};

it('restores a guided draft, opens its saved step and continues writing in the regular editor', async () => {
  jest.doMock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({left: 0, right: 0, top: 0, bottom: 0})}));
  jest.doMock('../../components/journal/shared/DraggableJournalBlock', () => ({children}: {children: React.ReactNode}) => children);
  jest.doMock('react-native-sound', () => jest.fn());
  jest.doMock('../../components/ScriptureReaderModal', () => () => null);
  jest.doMock('../../services/scriptureReaderService', () => ({}));
  const Editor = require('../../components/journal/GuidedReflectionExperience').default;
  const {saveGuidedReflectionDraft, loadGuidedReflectionDraft, guidedReflectionDraftKey} = require('../../storage/guidedReflectionDraftStorage') as typeof import('../../storage/guidedReflectionDraftStorage');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const day = '2026-11-27';
  await saveGuidedReflectionDraft(day, guidedDraft);
  const document = await savedBackupDocument();
  expect(inspectLocalSnapshotResult(document).entrySections).toContainEqual(['Guided reflection drafts', 1]);
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  const preview = await compare();
  expect(preview).toMatchObject({count: 1, held: 0});
  interruptWriteAt(guidedReflectionDraftKey(day, guidedDraft.pathId));
  await expect(preview.confirm()).rejects.toThrow();
  expect(rows.size).toBe(0);
  await (await compare()).confirm();
  expect(await loadGuidedReflectionDraft(day, guidedDraft.pathId)).toEqual(guidedDraft);
  expect((await compare()).groups.matching).toHaveLength(1);
  render(<Editor selectedDate={day} onSelectQuestion={jest.fn()} onCancel={jest.fn()} onSave={jest.fn()} />);
  fireEvent.press(await screen.findByText(guidedDraft.pathTitle));
  expect(await screen.findByText('LOOK CLEARLY')).toBeTruthy();
  expect(await screen.findByDisplayValue('We made time')).toBeTruthy();
  fireEvent.changeText(await screen.findByDisplayValue('My next thought'), 'My continued thought');
  await waitFor(async () => {
    const draft = await loadGuidedReflectionDraft(day, guidedDraft.pathId);
    expect(draft?.currentStepId).toBe('look-clearly');
    expect(draft?.answers.find(answer => answer.stepId === 'look-clearly')?.notes).toEqual(expect.arrayContaining([
      expect.objectContaining({id: 'question', text: 'My continued thought'}),
    ]));
    expect(draft?.answers.find(answer => answer.stepId === 'respond')).toBeDefined();
  });
});

it('protects guided writing on the device and holds media, unknown paths and unreadable answers', async () => {
  const {saveGuidedReflectionDraft, guidedReflectionDraftKey} = require('../../storage/guidedReflectionDraftStorage') as typeof import('../../storage/guidedReflectionDraftStorage');
  const {rows} = useRestoreTestStorage();
  const day = '2026-11-27';
  const key = (date: string) => guidedReflectionDraftKey(date, guidedDraft.pathId);
  await saveGuidedReflectionDraft(day, guidedDraft);
  [
    {answers: [{stepId: 'name-it', notes: [{id: 'p', kind: 'photo', text: '', uri: 'original.jpg'}]}]},
    {answers: [{stepId: 'name-it', notes: [{id: 'v', kind: 'voice', text: ''}]}]},
    {answers: [{stepId: 'name-it', selected: [false], notes: []}]},
    {answers: [{stepId: 'name-it', notes: [{id: 'orphan', kind: 'text', text: 'nested', parentColumnId: 'missing', columnSide: 'left'}]}]},
    {currentStepId: 'future-step'}, {completed: true}, {pathId: 'unknown'},
  ].forEach((changes, i) => {
    rows.set(key('2026-11-0' + (i + 1)), JSON.stringify({...guidedDraft, ...changes}));
  });
  const document = await savedBackupDocument();
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  const preview = await compare();
  expect(preview).toMatchObject({count: 1, held: 7});
  expect(preview.groups.backupOnly.filter(item => item.reason.includes('media'))).toHaveLength(2);
  expect(preview.groups.backupOnly.some(item => item.reason.includes('note blocks'))).toBe(true);
  await saveGuidedReflectionDraft(day, {...guidedDraft, entryTitle: 'Device edit'});
  await expect(preview.confirm()).rejects.toThrow(/changed/);
  await saveGuidedReflectionDraft('2026-11-28', guidedDraft);
  const later = await compare();
  expect(later).toMatchObject({count: 0, held: 7});
  expect(later.groups.review[0].device[0].title).toBe('Device edit');
  expect(later.groups.deviceOnly).toHaveLength(1);
  expect(rows.size).toBe(2);
});

const meetingDraft = {
  selectedDate: '2026-11-27', sessionNoteType: 'meeting' as const, reflectionId: null,
  title: 'Planning meeting', mainScripture: '', mainScriptureInput: '', series: '', part: '', speaker: 'Team',
  church: '', blocks: [{id: 'idea', kind: 'text' as const, text: 'Meet on Friday'}], notice: '', carry: '',
  prayer: '', prayerAnswer: '', showDetails: true, stage: 2 as const, reflectionStep: 0,
};

it('restores standalone and record-linked Session Note writing together, rolls back a failure and recognizes a repeat', async () => {
  const {saveSessionNotesDraft, loadSessionNotesDraft, sessionNotesDraftKey} = require('../../storage/sessionNotesDraftStorage') as typeof import('../../storage/sessionNotesDraftStorage');
  const {createLocalReflection} = require('../../storage/reflectionStorage') as typeof import('../../storage/reflectionStorage');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const day = meetingDraft.selectedDate;
  const parent = await createLocalReflection({type: 'sermon', selected_date: day, title: 'Original note',
    content: JSON.stringify({blocks: []}), metadata: {is_complete: true}});
  const standalone = await saveSessionNotesDraft(meetingDraft);
  const linked = await saveSessionNotesDraft({...meetingDraft, sessionNoteType: 'sermon', reflectionId: parent.id,
    title: 'Edited title'});
  const linkedKey = sessionNotesDraftKey(day, 'sermon', parent.id);
  linked.updatedAt = new Date(Date.parse(parent.updated_at) + 1000).toISOString();
  rows.set(linkedKey, JSON.stringify(linked));
  const document = await savedBackupDocument();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  expect(inspectLocalSnapshotResult(document).entrySections).toContainEqual(['Session Note drafts', 2]);
  rows.clear();
  const first = await compare();
  expect(first).toMatchObject({count: 3, held: 0});
  interruptWriteAt(linkedKey);
  await expect(first.confirm()).rejects.toThrow();
  expect(rows.size).toBe(0);
  await (await compare()).confirm();
  expect(await loadSessionNotesDraft(day, 'meeting')).toEqual(standalone);
  expect(await loadSessionNotesDraft(day, 'sermon', parent.id)).toEqual(linked);
  expect((await compare()).groups.matching).toHaveLength(3);
  rows.delete(linkedKey);
  const key = Array.from(rows.keys()).find(key => key.endsWith(':' + parent.id))!;
  rows.set(key, JSON.stringify({...JSON.parse(rows.get(key)!), title: 'Changed on this device'}));
  expect(await compare()).toMatchObject({count: 0, held: 1});
});

it('preserves competing Session Note writing and holds orphaned edits, media and invalid editor steps', async () => {
  const {saveSessionNotesDraft, sessionNotesDraftKey} = require('../../storage/sessionNotesDraftStorage') as typeof import('../../storage/sessionNotesDraftStorage');
  const {rows} = useRestoreTestStorage();
  const saved = await saveSessionNotesDraft(meetingDraft);
  [{stage: '2'}, {blocks: [{id: 'p', kind: 'photo', text: '', uri: 'local.jpg'}]},
    {blocks: [{id: 'v', kind: 'voice', text: ''}]}, {reflectionId: 'missing-note'}].forEach((change, i) => {
    const draft = {...saved, ...change, selectedDate: '2026-11-0' + (i + 1)};
    rows.set(sessionNotesDraftKey(draft.selectedDate, 'meeting', draft.reflectionId), JSON.stringify(draft));
  });
  const document = await savedBackupDocument();
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  const preview = await compare();
  expect(preview).toMatchObject({count: 1, held: 4});
  await saveSessionNotesDraft({...meetingDraft, title: 'Newer device writing'});
  await expect(preview.confirm()).rejects.toThrow(/changed/);
  const reviewed = await compare();
  expect(reviewed).toMatchObject({count: 0, held: 4});
  expect(reviewed.groups.review[0]?.device[0].title).toBe('Newer device writing');
});

it('restores all eight routine draft formats, reopens through the daily draft hook and retries interrupted additions', async () => {
  const {renderHook} = require('@testing-library/react-native') as typeof import('@testing-library/react-native');
  const {useRoutineDraft} = require('../../hooks/useRoutineDraft') as typeof import('../../hooks/useRoutineDraft');
  const {rows, interruptWriteAt} = useRestoreTestStorage();
  const day = '2026-11-27';
  const drafts: Array<['morning' | 'evening', string, unknown]> = [
    ['morning', 'underneath', 'Still thinking'],
    ['morning', 'carry', {selectedAttributes: [], customAttribute: 'Patience', showCustomInput: true}],
    ['morning', 'todays_focus', {personalText: 'Call home', priorities: ['Listen'], customFocus: ''}],
    ['morning', 'todos', [{text: 'Call home'}, {text: ''}, {text: ''}]],
    ['evening', 'gratitude', ['A visit', '', '']],
    ['evening', 'win', {selectedWinTypeId: 'showed-up', quietWin: 'I went', customWin: '', isOtherStateActive: false}],
    ['evening', 'looking_forward', {lookingAheadText: 'Our walk', customEmotion: ''}],
    ['evening', 'wisdom', {selectedIds: [], applications: {}, customWisdom: 'Make time', showCustom: true, text: ''}],
  ];
  for (const [routine, step, value] of drafts) {
    rows.set(['routine_draft', routine, day, step].join(':'), JSON.stringify(value));
  }
  const original = new Map(rows);
  const document = await savedBackupDocument();
  expect(inspectLocalSnapshotResult(document).entrySections).toContainEqual(['Routine drafts', 8]);
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  const preview = await compare();
  expect(preview).toMatchObject({count: 8, held: 0});
  interruptWriteAt('routine_draft:morning:' + day + ':underneath');
  await expect(preview.confirm()).rejects.toThrow();
  expect(rows.size).toBe(0);
  await (await compare()).confirm();
  expect(rows).toEqual(original);
  expect((await compare()).groups.matching).toHaveLength(8);
  for (const [routine, step, value] of drafts) {
    const restore = jest.fn();
    const hook = renderHook(() => useRoutineDraft(routine, day, step, null, restore));
    await waitFor(() => expect(restore).toHaveBeenCalledWith(value));
    hook.unmount();
  }
});

it('holds completed, linked and malformed routine drafts and preserves writing entered after comparison', async () => {
  const {rows} = useRestoreTestStorage();
  const {saveRoutineState} = require('../../storage/routineStateStorage') as typeof import('../../storage/routineStateStorage');
  const day = '2026-11-27';
  const key = 'routine_draft:morning:' + day + ':underneath';
  rows.set(key, JSON.stringify('Backup writing'));
  rows.set('routine_draft:morning:' + day + ':todos', JSON.stringify([{text: 'Prior item', id: 'prior-id'}]));
  rows.set('routine_draft:evening:' + day + ':gratitude', JSON.stringify([false]));
  rows.set('routine_draft:morning:2026-02-30:underneath', JSON.stringify('Unverified date'));
  rows.set('routine_draft:evening:' + day + ':underneath', JSON.stringify('Wrong routine'));
  const document = await savedBackupDocument();
  rows.clear();
  const compare = () => compareLocalSnapshotResult(document, jest.fn());
  const preview = await compare();
  expect(preview).toMatchObject({count: 1, held: 4});
  rows.set(key, JSON.stringify('Device writing'));
  await expect(preview.confirm()).rejects.toThrow(/changed/);
  expect((await compare()).groups.review[0].id).toBe(key);
  rows.delete(key);
  await saveRoutineState('morning', day, {completed_steps: ['underneath']});
  expect(await compare()).toMatchObject({count: 0, held: 5});
});
