import {setAutomaticNewNotes, forgetAutomaticSavedNote, enableAutomaticSavedNote, resumeAutomaticSavedNote, addSavedPracticeSessionNote, checkSavedSessionNote, listSavedSessionNotes, reopenSavedPracticeSessionNote, uploadSavedPracticeSessionNote} from '../checkSavedSessionNote';
import {getAllLocalReflectionsByType, getLocalReflection} from '../../storage/reflectionStorage';
import {readFirstDeviceRecord} from '../firstDeviceVaultRecord';
import archive from '../../native/NativeJournalArchiveCrypto';

import {compareLocalSnapshotResult} from '../prepareJournalPhotoManifest';
jest.mock('../prepareJournalPhotoManifest', () => ({
  ...jest.requireActual('../prepareJournalPhotoManifest'),
  compareLocalSnapshotResult: jest.fn(),
}));
import * as keys from 'react-native-keychain';
jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: {WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only'},
  SECURITY_LEVEL: {SECURE_SOFTWARE: 'software'},
  setGenericPassword: jest.fn(), getGenericPassword: jest.fn(), resetGenericPassword: jest.fn(),
}));
import * as queue from '../savedNoteEditQueue';
jest.mock('../savedNoteEditQueue', () => ({replaceNewNoteConsent: jest.fn(), authorizeWatchedNote: jest.fn(), pendingAutomaticNotes: jest.fn(), savedNoteRevision: jest.fn(), savedNoteEditStatus: jest.fn()}));
import * as practice from '../prepareSignedPractice';
jest.mock('../prepareSignedPractice', () => ({
  readPairedPracticeVault: jest.fn(), uploadPracticePhotoArchive: jest.fn(), downloadPairedPracticeFile: jest.fn(),
  confirmPairedPracticeOwner: jest.fn(), resumePendingSavedNoteUpload: jest.fn(),
}));
jest.mock('uuid', () => ({v4: require('node:crypto').randomUUID}));
jest.mock('../../storage/reflectionStorage', () => ({
  getAllLocalReflectionsByType: jest.fn(), getLocalReflection: jest.fn(),
}));
jest.mock('../firstDeviceVaultRecord', () => ({readFirstDeviceRecord: jest.fn()}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({__esModule: true, default: {
  wrapPracticeVaultForDevice: jest.fn(), encodePracticeVaultFile: jest.fn(), stagePracticeVaultDownload: jest.fn(), describeLocalPickerPhoto: jest.fn(), stageVaultSnapshot: jest.fn(),
  prepareVaultSnapshotImport: jest.fn(), readLocalRestoreFrame: jest.fn(), previewVaultSnapshot: jest.fn(), discardVaultSnapshot: jest.fn(),
}}));

const uri = 'file:///cache/12345678-1234-1234-1234-123456789abc.png';
const digest = 'c'.repeat(64);
const note = {
  id: 'session', type: 'sermon', selected_date: '2026-09-17', title: 'Sunday',
  created_at: '2026-09-17T12:00:00Z', updated_at: '2026-09-17T12:00:00Z',
  content: JSON.stringify({title: 'Sunday', blocks: [{id: 'photo1', kind: 'photo', uri}]}),
};
const owner = 'bef1e77b-8c6e-4105-827a-a55a92e85033';
const vault = '30d653be-875a-44f3-8589-1c9f148016d5';
const code = 'a'.repeat(64);
const leaf = 'journal-vault-aB1234';
const linked = {...note, linked_account_id: owner};

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(getLocalReflection).mockResolvedValue(note);
  jest.mocked(readFirstDeviceRecord).mockResolvedValue({challengeId: owner,
    wrapper: {vaultId: vault, wrapped: '01' + '0'.repeat(144), fingerprint: digest}});
  jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('123:' + digest);
  jest.mocked(archive.stageVaultSnapshot).mockResolvedValue('/cache/' + leaf);
});

it('reopens a saved Session Note with its selected local photo under the same vault', async () => {
  jest.mocked(archive.previewVaultSnapshot).mockImplementation(async (...args) => {
    const stage = jest.mocked(archive.stageVaultSnapshot).mock.calls[0];
    expect(args).toEqual([...stage.slice(0, 5), leaf]);
    const manifest = stage[5];
    expect(manifest).not.toContain(uri);
    expect(stage[6]).toBe([123, digest, uri].join('\t'));
    return JSON.stringify({photos: [[123, digest]], manifestByteLength: Buffer.byteLength(manifest),
      containerByteLength: 50000}) + '\n' + manifest;
  });
  await expect(checkSavedSessionNote(owner, note, code)).resolves.toBe(1);
  expect(archive.discardVaultSnapshot).toHaveBeenCalledWith(leaf);
});

it('cleans up a staged backup when verification fails', async () => {
  jest.mocked(archive.previewVaultSnapshot).mockRejectedValue(new Error('Unable to verify'));
  await expect(checkSavedSessionNote(owner, note, code)).rejects.toThrow('Unable to verify');
  expect(archive.discardVaultSnapshot).toHaveBeenCalledWith(leaf);
});

it('skips account-linked notes and rechecks ownership after selection', async () => {
  jest.mocked(getAllLocalReflectionsByType).mockResolvedValue([linked, note]);
  expect(await listSavedSessionNotes()).toEqual([{id: note.id, title: note.title, selected_date: note.selected_date}]);
  jest.mocked(getLocalReflection).mockResolvedValue(linked);
  await expect(checkSavedSessionNote(owner, note, code)).rejects.toThrow('no longer available');
  expect(archive.stageVaultSnapshot).not.toHaveBeenCalled();
});

it('uploads only the encrypted file and reopens it by ID on a second installation', async () => {
  const wrapper = {vaultId: vault, wrapped: '01' + '0'.repeat(144), fingerprint: digest};
  jest.mocked(practice.readPairedPracticeVault).mockResolvedValue(wrapper);
  jest.mocked(archive.encodePracticeVaultFile).mockResolvedValue('ZW5jcnlwdGVk');
  jest.mocked(practice.downloadPairedPracticeFile).mockResolvedValue('ZW5jcnlwdGVk');
  const receiverLeaf = 'journal-vault-second';
  jest.mocked(archive.stagePracticeVaultDownload).mockResolvedValue(receiverLeaf);
  jest.mocked(archive.previewVaultSnapshot).mockImplementation(async () => {
    const manifest = jest.mocked(archive.stageVaultSnapshot).mock.calls.slice(-1)[0][5];
    return JSON.stringify({photos: [[123, digest]], manifestByteLength: Buffer.byteLength(manifest),
      containerByteLength: 50000}) + '\n' + manifest;
  });
  const {snapshotId, photos} = await uploadSavedPracticeSessionNote(owner, note, code);
  expect(photos).toBe(1);
  expect(practice.uploadPracticePhotoArchive).toHaveBeenCalledWith({owner, snapshotId, ciphertext: 'ZW5jcnlwdGVk'});
  await expect(reopenSavedPracticeSessionNote(owner, snapshotId, code)).resolves.toEqual({
    title: note.title, date: note.selected_date, photos: 1,
  });
  expect(practice.downloadPairedPracticeFile).toHaveBeenCalledWith(owner, snapshotId);
  expect(archive.stagePracticeVaultDownload).toHaveBeenCalledWith('ZW5jcnlwdGVk');
  expect(practice.confirmPairedPracticeOwner).toHaveBeenCalledWith(owner);
  expect(archive.discardVaultSnapshot).toHaveBeenCalledWith(receiverLeaf);
  await expect(reopenSavedPracticeSessionNote(owner, vault, code)).rejects.toThrow('selected Session Note');
  expect(readFirstDeviceRecord).not.toHaveBeenCalled();
  const revision = 'watched-revision';
  jest.mocked(queue.savedNoteRevision).mockReturnValue(revision);
  jest.mocked(queue.savedNoteEditStatus).mockResolvedValue({watched: true, queued: true, revision: 'later-edit'});
  await expect(uploadSavedPracticeSessionNote(owner, note, code, revision)).rejects.toThrow('queued edit changed');
  expect(practice.uploadPracticePhotoArchive).toHaveBeenCalledTimes(1);
  jest.mocked(queue.savedNoteEditStatus).mockResolvedValue({watched: true, queued: true, revision});
  await uploadSavedPracticeSessionNote(owner, note, code, revision);
  expect(practice.uploadPracticePhotoArchive).toHaveBeenLastCalledWith(expect.objectContaining({editRevision: revision}));
});

it('stops before reading a note or downloading its file when device authorization fails', async () => {
  jest.mocked(practice.readPairedPracticeVault).mockRejectedValue(new Error('Device permission expired'));
  await expect(uploadSavedPracticeSessionNote(owner, note, code)).rejects.toThrow('expired');
  await expect(reopenSavedPracticeSessionNote(owner, vault, code)).rejects.toThrow('expired');
  expect(getLocalReflection).not.toHaveBeenCalled();
  expect(practice.downloadPairedPracticeFile).not.toHaveBeenCalled();
  expect(practice.uploadPracticePhotoArchive).not.toHaveBeenCalled();
});

it('adds only a missing note after owner confirmation and releases the photo reader on every path', async () => {
  const wrapper = {vaultId: vault, wrapped: '01' + '0'.repeat(144), fingerprint: digest};
  jest.mocked(practice.readPairedPracticeVault).mockResolvedValue(wrapper);
  jest.mocked(archive.encodePracticeVaultFile).mockResolvedValue('ZW5jcnlwdGVk');
  jest.mocked(archive.previewVaultSnapshot).mockImplementation(async () => {
    const manifest = jest.mocked(archive.stageVaultSnapshot).mock.calls[0][5];
    return JSON.stringify({photos: [[123, digest]], manifestByteLength: Buffer.byteLength(manifest),
      containerByteLength: 50000}) + '\n' + manifest;
  });
  const {snapshotId} = await uploadSavedPracticeSessionNote(owner, note, code);
  const token = 'a'.repeat(32);
  const document = await archive.previewVaultSnapshot('', '', '', '', '', '');
  jest.mocked(archive.prepareVaultSnapshotImport).mockResolvedValue(document.replace('{', '{"mediaRestoreToken":"' + token + '",'));
  jest.mocked(archive.stagePracticeVaultDownload).mockResolvedValue(leaf);
  const confirm = jest.fn();
  const review = {count: 1, held: 0, groups: {backupOnly: [{}], matching: []}, confirm};
  jest.mocked(compareLocalSnapshotResult).mockResolvedValue(review as unknown as Awaited<ReturnType<typeof compareLocalSnapshotResult>>);
  const add = () => addSavedPracticeSessionNote(owner, snapshotId, code);
  jest.mocked(practice.confirmPairedPracticeOwner).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Signed out'));
  await expect(add()).rejects.toThrow('Signed out');
  expect(confirm).not.toHaveBeenCalled();
  await expect(add()).resolves.toMatchObject({added: true});
  review.count = 0;
  await expect(add()).rejects.toThrow('different version');
  Object.assign(review.groups, {backupOnly: [], matching: [{}]});
  await expect(add()).resolves.toMatchObject({added: false});
  expect(compareLocalSnapshotResult).toHaveBeenLastCalledWith(expect.any(String), expect.any(Function), false, 'saved-session-note');
  await expect(addSavedPracticeSessionNote(owner, snapshotId, code, 'copy')).resolves.toMatchObject({added: false});
  expect(compareLocalSnapshotResult).toHaveBeenLastCalledWith(expect.any(String), expect.any(Function), false, 'saved-session-note-copy');
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(archive.readLocalRestoreFrame).toHaveBeenCalledTimes(5);
  expect(archive.readLocalRestoreFrame).toHaveBeenCalledWith(token, true);
});

describe('automatic backup on an approved phone', () => {
  const authorization = 'opt-in-token';
  const deviceSecret = 'b'.repeat(64);
  const wrapped = '01' + 'd'.repeat(144);
  const remote = {vaultId: vault, fingerprint: digest, wrapped: '01' + '0'.repeat(144)};
  const service = 'app.journal.sifia.qa.auto-note.' + owner + '.' + note.selected_date + '.' + note.id;
  const password = JSON.stringify({secret: deviceSecret, wrapped, vaultId: vault, fingerprint: digest});
  beforeEach(() => {
    jest.mocked(practice.readPairedPracticeVault).mockResolvedValue(remote);
    jest.mocked(queue.pendingAutomaticNotes).mockResolvedValue([{...note, authorization}]);
    jest.mocked(keys.getGenericPassword).mockResolvedValue({username: authorization, password, service, storage: 'keychain'});
  });

  it('keeps the independent device credential in protected storage after one-time opt-in', async () => {
    jest.mocked(archive.wrapPracticeVaultForDevice).mockResolvedValue(deviceSecret + ':' + wrapped);
    jest.mocked(queue.authorizeWatchedNote).mockResolvedValue(authorization);
    jest.mocked(keys.setGenericPassword).mockResolvedValue({service, storage: 'keychain'});
    await enableAutomaticSavedNote(owner, note, code);
    expect(keys.setGenericPassword).toHaveBeenCalledWith(authorization, password, {
      service, accessible: keys.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      securityLevel: keys.SECURITY_LEVEL.SECURE_SOFTWARE, cloudSync: false,
    });
    expect(password).not.toContain(code);
    expect(practice.uploadPracticePhotoArchive).not.toHaveBeenCalled();
  });

  it('removes the unused protected key if the new-note setting cannot be saved', async () => {
    jest.mocked(archive.wrapPracticeVaultForDevice).mockResolvedValue(deviceSecret + ':' + wrapped);
    jest.mocked(keys.setGenericPassword).mockResolvedValue({service, storage: 'keychain'});
    jest.mocked(queue.replaceNewNoteConsent).mockRejectedValue(new Error('disk full'));
    await expect(setAutomaticNewNotes(owner, code)).rejects.toThrow('disk full');
    const [credential, storedValue, options] = jest.mocked(keys.setGenericPassword).mock.calls[0];
    expect(storedValue).toBe(password);
    expect(options).toMatchObject({service: 'app.journal.sifia.qa.new-notes.' + owner + '.' + credential, cloudSync: false});
    expect(keys.resetGenericPassword).toHaveBeenCalledWith({service: options?.service});
  });

  it('removes the device credential when future-note backup is turned off', async () => {
    jest.mocked(queue.replaceNewNoteConsent).mockResolvedValue(authorization);
    await setAutomaticNewNotes(owner);
    expect(keys.resetGenericPassword).toHaveBeenCalledWith({service: 'app.journal.sifia.qa.new-notes.' + owner + '.' + authorization});
    expect(archive.wrapPracticeVaultForDevice).not.toHaveBeenCalled();
  });

  it('preserves the older account credential when a different note is removed', async () => {
    const legacy = 'app.journal.sifia.qa.auto-note.' + owner;
    await forgetAutomaticSavedNote(owner, note, 'some-other-token');
    expect(keys.resetGenericPassword).toHaveBeenCalledTimes(1);
    expect(keys.resetGenericPassword).toHaveBeenCalledWith({service});
    await forgetAutomaticSavedNote(owner, note, authorization);
    expect(keys.resetGenericPassword).toHaveBeenCalledWith({service: legacy});
  });

  it('drains a second edit made while the first upload is in flight', async () => {
    let revision = 'first';
    jest.mocked(queue.savedNoteRevision).mockImplementation(() => revision);
    jest.mocked(queue.savedNoteEditStatus).mockImplementation(async () => ({watched: true, queued: true, revision}));
    jest.mocked(archive.encodePracticeVaultFile).mockResolvedValue('ciphertext');
    jest.mocked(archive.previewVaultSnapshot).mockImplementation(async () => {
      const manifest = jest.mocked(archive.stageVaultSnapshot).mock.calls.slice(-1)[0][5];
      return JSON.stringify({photos: [[123, digest]], manifestByteLength: Buffer.byteLength(manifest),
        containerByteLength: 50000}) + '\n' + manifest;
    });
    jest.mocked(practice.uploadPracticePhotoArchive).mockImplementationOnce(async () => {
      revision = 'second';
      void resumeAutomaticSavedNote(owner);
      return 1;
    });
    await resumeAutomaticSavedNote(owner);
    const requests = jest.mocked(practice.uploadPracticePhotoArchive).mock.calls.map(([value]) => value);
    expect(requests).toEqual(['first', 'second'].map(editRevision => ({
      owner, editRevision, authorization, snapshotId: expect.any(String), ciphertext: 'ciphertext',
    })));
  });

  it('continues to the next selected note if the first has a missing photo', async () => {
    const b = {...note, id: 'other'};
    jest.mocked(queue.pendingAutomaticNotes).mockResolvedValue([{...note, authorization}, {...b, authorization: 'second'}]);
    jest.mocked(queue.savedNoteEditStatus).mockResolvedValue({watched: true, queued: true, revision: 'edited'});
    jest.mocked(queue.savedNoteRevision).mockReturnValue('edited');
    jest.mocked(keys.getGenericPassword).mockResolvedValueOnce({username: authorization, service, password, storage: 'keychain'})
      .mockResolvedValueOnce({username: 'second', service, password, storage: 'keychain'});
    jest.mocked(getLocalReflection).mockResolvedValueOnce(note).mockResolvedValueOnce(b);
    jest.mocked(archive.describeLocalPickerPhoto).mockRejectedValueOnce(new Error('Missing photo'));
    jest.mocked(archive.previewVaultSnapshot).mockImplementation(async () => {
      const manifest = jest.mocked(archive.stageVaultSnapshot).mock.calls[0][5];
      return JSON.stringify({photos: [[123, digest]], manifestByteLength: Buffer.byteLength(manifest),
        containerByteLength: 50000}) + '\n' + manifest;
    });
    await expect(resumeAutomaticSavedNote(owner)).rejects.toThrow();
    expect(practice.uploadPracticePhotoArchive).toHaveBeenCalledTimes(1);
    expect(practice.uploadPracticePhotoArchive).toHaveBeenCalledWith(expect.objectContaining({authorization: 'second'}));
  });

  it('stops before encryption when the watch is replaced or the vault changes', async () => {
    jest.mocked(queue.savedNoteEditStatus).mockResolvedValue({watched: true, queued: true, revision: 'edited'});
    jest.mocked(queue.pendingAutomaticNotes).mockResolvedValueOnce([{...note, authorization: 'new-watch'}]);
    await resumeAutomaticSavedNote(owner);
    expect(practice.readPairedPracticeVault).not.toHaveBeenCalled();
    jest.mocked(practice.readPairedPracticeVault).mockResolvedValue({...remote, fingerprint: 'e'.repeat(64)});
    await expect(resumeAutomaticSavedNote(owner)).rejects.toThrow('current vault');
    expect(archive.stageVaultSnapshot).not.toHaveBeenCalled();
    expect(practice.uploadPracticePhotoArchive).not.toHaveBeenCalled();
  });
});
