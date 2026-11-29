import {uploadSubscriberBackup} from '../journalSubscriberBackupUpload';

const owner = '550e8400-e29b-41d4-a716-446655440000';
const snapshotId = 'ba6659d7-4c71-4789-94f8-238f60aba6fd';
const challengeId = '87898c8a-7a7f-4877-b71b-b89c54c972ab';
const ciphertext = 'AQID';
const selection = {note: {id: 'note', selected_date: '2026-11-29'}, code: 'b'.repeat(64)};
const mockSession = jest.fn();
const mockRequest = jest.fn();
const mockNative = {subscriberHistoryProof: jest.fn(), subscriberUploadProof: jest.fn(), encodeSubscriberVaultFile: jest.fn()};
const mockStage = jest.fn();
const mockQueue = {read: jest.fn(), save: jest.fn(), remove: jest.fn(), close: jest.fn()};
const mockFetch = jest.fn();
const originalFetch = global.fetch;
jest.mock('../journalSubscriberConnection', () => ({subscriberConnection: () => ({
  currentToken: mockSession, request: mockRequest, audience: 'journal-test',
})}));
jest.mock('../../config/environment', () => ({ENV: {SUPABASE_ANON_KEY: 'fixture'}}));
jest.mock('../journalSubscriberEnrollment', () => ({enrolledSubscriberWrapper: async () => ({vaultId: 'vault'})}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({__esModule: true, default: mockNative}));
jest.mock('../journalSavedSessionNoteSnapshot', () => ({withSavedSessionNote: (...args: unknown[]) => mockStage(...args)}));
jest.mock('../journalSubscriberUploadQueue', () => ({openSubscriberUploadQueue: async () => mockQueue}));

beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = mockFetch;
  mockSession.mockResolvedValue('session');
  mockRequest.mockResolvedValue({challengeId});
  mockNative.subscriberHistoryProof.mockResolvedValue({publicKeyHex: 'key'});
  mockNative.subscriberUploadProof.mockResolvedValue({publicKeyHex: 'key', digest: 'c'.repeat(64), signatureDer: '3006020101020102'});
  mockNative.encodeSubscriberVaultFile.mockResolvedValue(ciphertext);
  mockStage.mockImplementation((_owner, _note, _code, _wrapper, consume) => consume('encrypted-file', snapshotId));
  mockFetch.mockResolvedValue({ok: true, json: async () => ({snapshotId, status: 'stored', verifiedBytes: 3})});
});
afterEach(() => {global.fetch = originalFetch;});

it('sends the selected encrypted bytes and clears the pending version only after confirmation', async () => {
  await expect(uploadSubscriberBackup(owner, selection)).resolves.toBe('stored');
  expect(mockQueue.save).toHaveBeenCalledWith('journal-test/' + owner + '/vault/key', snapshotId, ciphertext);
  expect(mockNative.subscriberUploadProof).toHaveBeenCalledWith(owner, 'journal-test', challengeId, snapshotId, ciphertext);
  const [url, options] = mockFetch.mock.calls[0];
  expect(url).toMatch(/journal-cloud-subscriber-upload$/);
  expect([...options.body]).toEqual([1, 2, 3]);
  expect(JSON.stringify(options)).not.toContain(selection.code);
  expect(JSON.parse(options.headers['X-Journal-Proof'])).toMatchObject({challengeId, snapshotId, ciphertextBytes: 3});
  expect(mockQueue.remove).toHaveBeenCalledWith('journal-test/' + owner + '/vault/key', snapshotId);
});
it('retries an unconfirmed response with the exact same stored version', async () => {
  mockQueue.read.mockResolvedValue({snapshotId, ciphertext});
  mockFetch.mockResolvedValueOnce({ok: true, json: async () => ({status: 'stored', snapshotId, verifiedBytes: 2})});
  await expect(uploadSubscriberBackup(owner)).rejects.toThrow('does not match');
  expect(mockQueue.remove).not.toHaveBeenCalled();
  await expect(uploadSubscriberBackup(owner)).resolves.toBe('stored');
  expect(mockStage).not.toHaveBeenCalled();
  expect(mockFetch.mock.calls[1][1].body).toEqual(mockFetch.mock.calls[0][1].body);
});
it('preserves an earlier pending backup when a different note is selected', async () => {
  mockQueue.read.mockResolvedValue({snapshotId, ciphertext});
  await expect(uploadSubscriberBackup(owner, selection)).rejects.toThrow('Retry');
  expect(mockFetch).not.toHaveBeenCalled();
  expect(mockQueue.save).not.toHaveBeenCalled();
});
it('checks the signed-in account again immediately before sending bytes', async () => {
  mockQueue.read.mockResolvedValue({snapshotId, ciphertext});
  mockNative.subscriberUploadProof.mockImplementation(async () => {
    mockSession.mockRejectedValue(new Error('Account changed'));
    return {publicKeyHex: 'key', digest: 'c'.repeat(64), signatureDer: '3006020101020102'};
  });
  await expect(uploadSubscriberBackup(owner)).rejects.toThrow('Account changed');
  expect(mockFetch).not.toHaveBeenCalled();
  expect(mockQueue.remove).not.toHaveBeenCalled();
});
it('reports an empty retry without issuing a challenge', async () => {
  await expect(uploadSubscriberBackup(owner)).resolves.toBe('empty');
  expect(mockRequest).not.toHaveBeenCalled();
});
