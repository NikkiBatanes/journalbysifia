import {DeviceEventEmitter} from 'react-native';
import {countPendingSubscriberBackups, uploadSubscriberBackup} from '../journalSubscriberBackupUpload';

import {watchPendingSubscriberUpload} from '../journalSubscriberUploadRetry';
import type {NetInfoState} from '@react-native-community/netinfo';

const mockListen = jest.fn();
const mockEnrolled = jest.fn();
jest.mock('../journalSubscriberAutomaticBackup', () => ({queueAutomaticSubscriberBackup: jest.fn(async () => false)}));
jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: (listener: (state: NetInfoState) => void) => mockListen(listener),
}));

const owner = '550e8400-e29b-41d4-a716-446655440000';
const snapshotId = 'ba6659d7-4c71-4789-94f8-238f60aba6fd';
const challengeId = '87898c8a-7a7f-4877-b71b-b89c54c972ab';
const ciphertext = 'AQID';
const selection = {note: {id: 'note', selected_date: '2026-11-29'}, code: 'b'.repeat(64)};
const mockSession = jest.fn();
const mockRequest = jest.fn();
const mockNative = {subscriberHistoryProof: jest.fn(), subscriberUploadProof: jest.fn(), encodeSubscriberVaultFile: jest.fn(), encodeSubscriberVaultPart: jest.fn()};
const mockStage = jest.fn();
const mockQueue = {count: jest.fn(), read: jest.fn(), save: jest.fn(), saveParts: jest.fn(), remove: jest.fn(), close: jest.fn()};
const mockFetch = jest.fn();
const originalFetch = global.fetch;
jest.mock('../journalSubscriberConnection', () => ({subscriberConnection: () => ({
  currentToken: mockSession, request: mockRequest, audience: 'journal-test',
  endpoint: 'https://journal-test.supabase.co/functions/v1/journal-cloud-subscriber-upload',
})}));
jest.mock('../../config/environment', () => ({ENV: {SUPABASE_ANON_KEY: 'fixture'}}));
jest.mock('../journalSubscriberEnrollment', () => ({enrolledSubscriberWrapper: async () => ({vaultId: 'vault'}),
  hasConfirmedSubscriberEnrollment: (id: string) => mockEnrolled(id),
}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({__esModule: true, default: mockNative}));
jest.mock('../journalSavedSessionNoteSnapshot', () => ({withSavedSessionNote: (...args: unknown[]) => mockStage(...args)}));
jest.mock('../journalSubscriberUploadQueue', () => ({...jest.requireActual('../journalSubscriberUploadQueue'), openSubscriberUploadQueue: async () => mockQueue}));

let pending: {snapshotId: string; ciphertext: string}[];
beforeEach(() => {
  jest.resetAllMocks();
  pending = [];
  mockQueue.count.mockImplementation(async () => pending.length);
  mockQueue.read.mockImplementation(async () => pending[0]);
  mockQueue.save.mockImplementation(async (_scope, id, data) => {pending.push({snapshotId: id, ciphertext: data});});
  mockQueue.remove.mockImplementation(async (_scope, id) => {pending = pending.filter(item => item.snapshotId !== id);});
  global.fetch = mockFetch;
  mockSession.mockResolvedValue('session');
  mockRequest.mockResolvedValue({challengeId});
  mockNative.subscriberHistoryProof.mockResolvedValue({publicKeyHex: 'key'});
  mockNative.subscriberUploadProof.mockResolvedValue({publicKeyHex: 'key', digest: 'c'.repeat(64), signatureDer: '3006020101020102'});
  mockNative.encodeSubscriberVaultFile.mockResolvedValue(ciphertext);
  mockStage.mockImplementation((_owner, _note, _code, _wrapper, consume) => consume({leaf: 'encrypted-file', snapshotId, containerBytes: 3}));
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
it.each([0, 1])('checks the encrypted size at the 12 MiB boundary plus %i bytes before queueing', async extra => {
  const limit = 12 * 1024 * 1024;
  const size = limit + extra;
  mockStage.mockImplementationOnce((_owner, _note, _code, _wrapper, consume) =>
    consume({leaf: 'encrypted-file', snapshotId, containerBytes: size}));
  if (extra) {
    await expect(uploadSubscriberBackup(owner, selection)).resolves.toBe('too_large');
    expect(mockNative.encodeSubscriberVaultFile).not.toHaveBeenCalled();
    expect(mockQueue.save).not.toHaveBeenCalled();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  } else {
    const partBytes = 192 * 1024;
    mockNative.encodeSubscriberVaultPart.mockImplementation(async (_leaf, offset: number, total: number) =>
      Buffer.alloc(Math.min(partBytes, total - offset), 5).toString('base64'));
    mockQueue.saveParts.mockImplementation(async (_scope, id, total, readPart) => {
      const parts = [];
      for (let offset = 0; offset < total; offset += partBytes) parts.push(await readPart(offset));
      pending.push({snapshotId: id, ciphertext: parts.join('')});
    });
    const halfway = limit / 2;
    mockFetch
      .mockResolvedValueOnce({ok: true, json: async () => ({snapshotId, status: 'uploading', offset: 0})})
      .mockResolvedValueOnce({ok: true, json: async () => ({snapshotId, status: 'uploading', offset: halfway})})
      .mockRejectedValueOnce(new Error('offline'));
    await expect(uploadSubscriberBackup(owner, selection)).resolves.toBe('queued');
    expect(mockQueue.remove).not.toHaveBeenCalled();
    mockFetch
      .mockResolvedValueOnce({ok: true, json: async () => ({snapshotId, status: 'uploading', offset: halfway})})
      .mockResolvedValueOnce({ok: true, json: async () => ({snapshotId, status: 'stored', verifiedBytes: size})});
    await expect(uploadSubscriberBackup(owner)).resolves.toBe('stored');
    expect(mockFetch.mock.calls[4][1].headers['X-Journal-Offset']).toBe(String(halfway));
    expect(mockFetch.mock.calls[4][1].body.length).toBe(halfway);
    expect(mockQueue.saveParts).toHaveBeenCalledTimes(1);
  }
});

it('retries an unconfirmed response with the exact same stored version', async () => {
  pending.push({snapshotId, ciphertext});
  mockFetch.mockResolvedValueOnce({ok: true, json: async () => ({status: 'stored', snapshotId, verifiedBytes: 2})});
  const listener = jest.fn();
  const subscription = DeviceEventEmitter.addListener('journalSubscriberBackupStored', listener);
  try {
    await expect(uploadSubscriberBackup(owner)).rejects.toThrow('does not match');
    expect(mockQueue.remove).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    await expect(uploadSubscriberBackup(owner)).resolves.toBe('stored');
    expect(listener.mock.calls).toEqual([[owner]]);
  } finally {
    subscription.remove();
  }
  expect(mockStage).not.toHaveBeenCalled();
  expect(mockFetch.mock.calls[1][1].body).toEqual(mockFetch.mock.calls[0][1].body);
});
it('retains both selections offline and resumes at the first unconfirmed note after partial success', async () => {
  const earlierId = 'ba6659d7-4c71-4789-94f8-238f60aba6fe';
  pending.push({snapshotId: earlierId, ciphertext: 'BAUG'});
  mockFetch.mockRejectedValueOnce(new Error('offline'));
  await expect(uploadSubscriberBackup(owner, selection)).resolves.toBe('queued');
  expect(pending.map(item => item.snapshotId)).toEqual([earlierId, snapshotId]);

  mockFetch.mockResolvedValueOnce({ok: true, json: async () => ({snapshotId: earlierId, status: 'stored', verifiedBytes: 3})});
  mockFetch.mockRejectedValueOnce(new Error('offline again'));
  await expect(uploadSubscriberBackup(owner)).rejects.toThrow('offline again');
  expect(pending).toEqual([{snapshotId, ciphertext}]);

  await expect(uploadSubscriberBackup(owner)).resolves.toBe('stored');
  expect(pending).toEqual([]);
  expect(mockNative.subscriberUploadProof.mock.calls.map(call => call[3])).toEqual([earlierId, earlierId, snapshotId, snapshotId]);
  expect(mockStage).toHaveBeenCalledTimes(1);
});

it('keeps the same encrypted version when the confirmation stalls and ignores a late acknowledgment', async () => {
  jest.useFakeTimers();
  let acknowledge!: (value: unknown) => void;
  mockFetch.mockResolvedValueOnce({ok: true, json: () => new Promise(resolve => { acknowledge = resolve; })});
  try {
    const first = uploadSubscriberBackup(owner, selection);
    await jest.advanceTimersByTimeAsync(0);
    expect(acknowledge).toBeDefined();
    await expect(countPendingSubscriberBackups(owner)).resolves.toBe(1);
    expect(mockQueue.count).toHaveBeenCalledWith(['journal-test', owner, 'vault', 'key'].join('/'));
    expect(mockRequest).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(120000);
    await expect(first).resolves.toBe('queued');
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
    acknowledge({status: 'stored', snapshotId, verifiedBytes: 3});
    await jest.advanceTimersByTimeAsync(0);
    expect(pending).toEqual([{snapshotId, ciphertext}]);
    expect(mockQueue.remove).not.toHaveBeenCalled();
    await expect(uploadSubscriberBackup(owner)).resolves.toBe('stored');
    expect(mockQueue.save).toHaveBeenCalledTimes(1);
    expect(mockQueue.remove).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[1][1].body).toEqual(mockFetch.mock.calls[0][1].body);
  } finally { jest.useRealTimers(); }
});
it('checks the signed-in account again immediately before sending bytes', async () => {
  pending.push({snapshotId, ciphertext});
  mockNative.subscriberUploadProof.mockImplementation(async () => {
    mockSession.mockRejectedValue(new Error('Account changed'));
    return {publicKeyHex: 'key', digest: 'c'.repeat(64), signatureDer: '3006020101020102'};
  });
  await expect(uploadSubscriberBackup(owner)).rejects.toThrow('Account changed');
  expect(mockFetch).not.toHaveBeenCalled();
  expect(mockQueue.remove).not.toHaveBeenCalled();
});
it('withholds the local count if the signed-in account changes during the read', async () => {
  mockQueue.count.mockImplementationOnce(async () => {
    mockSession.mockRejectedValue(new Error('Account changed'));
    return 4;
  });
  await expect(countPendingSubscriberBackups(owner)).rejects.toThrow('Account changed');
  expect(mockRequest).not.toHaveBeenCalled();
  expect(mockFetch).not.toHaveBeenCalled();
});
it('reports an empty retry without issuing a challenge', async () => {
  await expect(uploadSubscriberBackup(owner)).resolves.toBe('empty');
  expect(mockRequest).not.toHaveBeenCalled();
});

describe('automatic retry while Journal is open', () => {
  const unsubscribe = jest.fn();
  const connection = (reachable: boolean | null) => {
    const listener = mockListen.mock.calls[mockListen.mock.calls.length - 1][0];
    listener({isConnected: true, isInternetReachable: reachable});
  };
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  beforeEach(() => {
    mockListen.mockReturnValue(unsubscribe);
    mockEnrolled.mockResolvedValue(true);
  });

  it('finishes the saved version after a restart and leaves a confirmed backup alone on reconnect', async () => {
    let saved: {snapshotId: string; ciphertext: string} | null = null;
    mockQueue.save.mockImplementation(async (_scope, id, data) => {saved = {snapshotId: id, ciphertext: data};});
    mockQueue.read.mockImplementation(async () => saved);
    mockQueue.remove.mockImplementation(async () => {saved = null;});
    mockFetch.mockRejectedValueOnce(new Error('connection interrupted'));
    await expect(uploadSubscriberBackup(owner, selection)).resolves.toBe('queued');
    const stop = watchPendingSubscriberUpload(owner);
    connection(null);
    connection(false);
    expect(mockEnrolled).not.toHaveBeenCalled();
    connection(true);
    connection(true);
    await settle();
    expect(mockEnrolled).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][1].body).toEqual(mockFetch.mock.calls[0][1].body);
    expect(mockQueue.remove).toHaveBeenCalledWith('journal-test/' + owner + '/vault/key', snapshotId);
    expect(mockStage).toHaveBeenCalledTimes(1);
    connection(false);
    connection(true);
    await settle();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    stop();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('drains two pending archives on one reconnect without staging either again', async () => {
    const nextId = 'ba6659d7-4c71-4789-94f8-238f60aba6ff';
    pending.push({snapshotId, ciphertext}, {snapshotId: nextId, ciphertext: 'BAUG'});
    mockFetch.mockResolvedValueOnce({ok: true, json: async () => ({snapshotId, status: 'stored', verifiedBytes: 3})});
    mockFetch.mockResolvedValueOnce({ok: true, json: async () => ({snapshotId: nextId, status: 'stored', verifiedBytes: 3})});
    const stop = watchPendingSubscriberUpload(owner);
    try {
      connection(true);
      await settle();
      expect(mockQueue.remove.mock.calls.map(call => call[1])).toEqual([snapshotId, nextId]);
      expect(pending).toEqual([]);
      expect(mockStage).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('preserves a reconnect during a failed attempt without retrying in a loop', async () => {
    pending.push({snapshotId, ciphertext});
    let fail!: () => void;
    mockFetch.mockImplementationOnce(() => new Promise((_resolve, reject) => {fail = () => reject(new Error('offline'));}));
    const stop = watchPendingSubscriberUpload(owner);
    connection(true);
    await settle();
    connection(false);
    connection(true);
    connection(true);
    fail();
    await settle();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockQueue.remove).toHaveBeenCalledTimes(1);
    stop();
  });

  it('skips unenrolled accounts and ignores a delayed enrollment check after sign-out or backgrounding', async () => {
    mockEnrolled.mockResolvedValueOnce(false);
    const stop = watchPendingSubscriberUpload(owner);
    connection(true);
    await settle();
    expect(mockQueue.read).not.toHaveBeenCalled();
    let confirm!: () => void;
    mockEnrolled.mockImplementationOnce(() => new Promise(resolve => {confirm = () => resolve(true);}));
    connection(false);
    connection(true);
    stop();
    confirm();
    await settle();
    expect(mockQueue.read).not.toHaveBeenCalled();
    expect(mockRequest).not.toHaveBeenCalled();
  });
});
