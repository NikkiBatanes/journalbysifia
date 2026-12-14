import {addMissingSubscriberEntries, previewSubscriberBackup, restoreSubscriberNoteCopy} from '../journalSubscriberBackupPreview';

const mockToken = jest.fn();
const mockRequest = jest.fn();
const mockNative = {
  subscriberHistoryProof: jest.fn(), subscriberDownloadProof: jest.fn(),
  stageSubscriberDownload: jest.fn(), readLocalRestoreFrame: jest.fn(), prepareVaultSnapshotImport: jest.fn(), discardVaultSnapshot: jest.fn(),
};
const mockWrapper = jest.fn();
const mockInspect = jest.fn();
const mockCompare = jest.fn();
const mockRestore = jest.fn();
jest.mock('../journalSavedSessionNoteRestore', () => ({restoreSavedSessionNote: (...args: unknown[]) => mockRestore(...args)}));
jest.mock('../journalSubscriberConnection', () => ({subscriberConnection: () => ({
  currentToken: mockToken, request: mockRequest, audience: 'journal-test',
  endpoint: 'https://journal-test.supabase.co/functions/v1/journal-cloud-subscriber-history',
})}));
jest.mock('../../config/environment', () => ({ENV: {SUPABASE_ANON_KEY: 'fixture'}}));
jest.mock('../journalSubscriberEnrollment', () => ({enrolledSubscriberWrapper: (...args: unknown[]) => mockWrapper(...args)}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({__esModule: true, default: mockNative}));
jest.mock('../../dev/prepareJournalPhotoManifest', () => ({inspectLocalSnapshotResult: (...args: unknown[]) => mockInspect(...args),
  mediaRestoreToken: () => 'media-token', compareLocalSnapshotResult: (...args: unknown[]) => mockCompare(...args)}));

const owner = '550e8400-e29b-41d4-a716-446655440000';
const snapshotId = 'ba6659d7-4c71-4789-94f8-238f60aba6fd';
const challenge = '87898c8a-7a7f-4877-b71b-b89c54c972ab';
const backup = {snapshotId, createdAt: '2026-11-29T00:00:00Z', bytes: 3};
const code = 'b'.repeat(64);
const originalFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = mockFetch;
  mockToken.mockResolvedValue('session');
  mockRequest.mockResolvedValue({challengeId: challenge});
  mockNative.subscriberHistoryProof.mockResolvedValue({publicKeyHex: 'key'});
  mockNative.subscriberDownloadProof.mockResolvedValue({publicKeyHex: 'key', signatureDer: '3006020101020102'});
  mockWrapper.mockResolvedValue({vaultId: owner, wrapped: 'sealed'});
  mockFetch.mockResolvedValue({ok: true, headers: {get: (key: string) =>
    key === 'X-Journal-Snapshot-Id' ? snapshotId : 'application/octet-stream'}, arrayBuffer: async () => new Uint8Array([1,2,3]).buffer});
  mockNative.stageSubscriberDownload.mockResolvedValue('temp-file');
  mockNative.prepareVaultSnapshotImport.mockResolvedValue('verified document');
  mockInspect.mockReturnValue({records: 2, photos: 1, entrySections: []});
});
afterEach(() => {global.fetch = originalFetch;});

it('signs the selected version, opens it locally and removes the encrypted temporary file', async () => {
  await expect(previewSubscriberBackup(owner, backup, code)).resolves.toEqual({records: 2, photos: 1, entrySections: []});
  expect(mockNative.subscriberDownloadProof).toHaveBeenCalledWith(owner, 'journal-test', challenge, snapshotId);
  expect(mockFetch.mock.calls[0][1].body).not.toContain(code);
  expect(mockNative.prepareVaultSnapshotImport).toHaveBeenCalledWith(owner.replace(/-/g, ''), owner.replace(/-/g, ''), code,
    'sealed', snapshotId.replace(/-/g, ''), 'temp-file');
  expect(mockInspect).toHaveBeenCalledWith('verified document', snapshotId);
  expect(mockNative.discardVaultSnapshot).toHaveBeenCalledWith('temp-file');
});
it('rejects a truncated file before staging', async () => {
  await expect(previewSubscriberBackup(owner, {...backup, bytes: 4}, code)).rejects.toThrow('Incomplete');
  expect(mockNative.stageSubscriberDownload).not.toHaveBeenCalled();
});
it('releases a stalled download and ignores its bytes if they arrive after timeout', async () => {
  jest.useFakeTimers();
  let finish!: (bytes: ArrayBuffer) => void;
  mockFetch.mockResolvedValueOnce({ok: true, headers: {get: (key: string) =>
    key === 'X-Journal-Snapshot-Id' ? snapshotId : 'application/octet-stream'},
    arrayBuffer: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; })});
  try {
    const first = expect(previewSubscriberBackup(owner, backup, code)).rejects.toThrow('timed out');
    await jest.advanceTimersByTimeAsync(0);
    expect(finish).toBeDefined();
    await jest.advanceTimersByTimeAsync(120000);
    await first;
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
    finish(new Uint8Array([1,2,3]).buffer);
    await jest.advanceTimersByTimeAsync(0);
    expect(mockNative.stageSubscriberDownload).not.toHaveBeenCalled();
    await expect(previewSubscriberBackup(owner, backup, code)).resolves.toEqual({records: 2, photos: 1, entrySections: []});
    expect(mockNative.stageSubscriberDownload).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); }
});
it('cleans up after a wrong code or damaged archive', async () => {
  mockNative.prepareVaultSnapshotImport.mockRejectedValue(new Error('Cannot decrypt'));
  await expect(previewSubscriberBackup(owner, backup, code)).rejects.toThrow('Cannot decrypt');
  expect(mockNative.discardVaultSnapshot).toHaveBeenCalledWith('temp-file');
});
it('discards the preview if the account changes during decryption', async () => {
  mockNative.prepareVaultSnapshotImport.mockImplementation(async () => {mockToken.mockRejectedValue(new Error('Account changed')); return 'document';});
  await expect(previewSubscriberBackup(owner, backup, code)).rejects.toThrow('Account changed');
  expect(mockNative.discardVaultSnapshot).toHaveBeenCalledWith('temp-file');
});

it('imports only the selected subscriber version as a copy and rechecks the owner at commit', async () => {
  mockNative.prepareVaultSnapshotImport.mockResolvedValue('opened');
  let selected = true;
  mockRestore.mockImplementation(async (_document, _snapshot, _mode, checkOwner) => {
    await checkOwner();
    selected = false;
    await checkOwner();
  });
  await expect(restoreSubscriberNoteCopy(owner, backup, code, () => selected)).rejects.toThrow('selection closed');
  expect(mockRestore).toHaveBeenCalledWith('opened', snapshotId, 'copy', expect.any(Function));
  expect(mockNative.prepareVaultSnapshotImport).toHaveBeenCalledWith(owner.replace(/-/g, ''), owner.replace(/-/g, ''),
    code, 'sealed', snapshotId.replace(/-/g, ''), 'temp-file');
  expect(mockNative.discardVaultSnapshot).toHaveBeenCalledWith('temp-file');
});

it('compares again and keeps all records when an equally sized set of missing items has changed', async () => {
  const confirm = jest.fn();
  mockInspect.mockReturnValue({records: 1, photos: 0, entrySections: [['Journal records', 1]]});
  const plan = {count: 1, held: 0, groups: {matching: [], review: [], backupOnlyDeletions: []}, confirm};
  mockCompare.mockResolvedValueOnce({...plan, additionKeys: ['first']}).mockResolvedValueOnce({...plan, additionKeys: ['other']});
  const preview = await previewSubscriberBackup(owner, backup, code);
  expect(preview.recovery?.ready).toBe(1);
  await expect(addMissingSubscriberEntries(owner, backup, code, preview.recovery!.keys, () => true)).rejects.toThrow('Reopen the preview');
  expect(confirm).not.toHaveBeenCalled();
  expect(mockNative.readLocalRestoreFrame).toHaveBeenCalledTimes(2);
});
