import sdk from 'react-native-purchases';
import {journalCloudBillingService as billing} from '../../services/journalCloudBillingService';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash, generateKeyPairSync, randomUUID, sign, verify} from 'node:crypto';
import {resumePendingSavedNoteUpload, checkPracticeAnnualPurchase, restorePracticeMonthlyPurchase, startFirstDeviceSetup, finishFirstDeviceSetup, uploadVaultPracticePhoto, recoverVaultPracticePhoto, recoverPracticeVaultAfterDeviceLoss, createHostedPracticeVault, saveHostedPracticeVault, recoverHostedPracticeVault, acceptPracticeApproval, approvePracticeDevice, getPracticePairingKey, uploadPracticePhotoArchive, downloadPracticePhotoArchive, listPracticeBackups, recoverSignedPracticeSnapshot, practiceFingerprint, rawPracticeSignature, reservePracticeSnapshot, uploadSignedPracticeSnapshot} from '../prepareSignedPractice';
import {restoreTransferredFixture} from '../journalArchiveTransferProbe';
import archive from '../../native/NativeJournalArchiveCrypto';
import {supabase} from '../../services/supabaseClient';

jest.mock('react-native-purchases', () => ({__esModule: true, default: {getAppUserID: jest.fn(), getCustomerInfo: jest.fn(), invalidateCustomerInfoCache: jest.fn()}}));
jest.mock('../../services/journalCloudBillingService', () => ({journalCloudBillingService: {getAuthenticatedUserId: jest.fn(), restorePurchases: jest.fn(), purchasePlan: jest.fn()}}));

jest.mock('../../services/supabaseClient', () => ({supabase: {auth: {getUser: jest.fn(), getSession: jest.fn()}}}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({practiceVaultSnapshot: jest.fn(), practiceRecoveryVerifier: jest.fn(), practiceRecoverySignature: jest.fn(), practiceAccountVaultRecovery: jest.fn(), practiceDeviceProof: jest.fn(), cloudPracticeSnapshot: jest.fn()}));
jest.mock('../../config/environment', () => ({getEnvironmentConfig: () => ({
  SUPABASE_URL: 'https://journal-test.supabase.co', SUPABASE_ANON_KEY: 'test-public',
})}));

let mockQueueDirectory: string;
jest.mock('../../services/journalEncryptedStorageSpike', () => ({getOrCreateSpikeEncryptionKey: () => 'local-test-only'}));
jest.mock('@op-engineering/op-sqlite', () => ({
  open: ({name}: {name: string}) => {
    const {DatabaseSync} = require('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(require('node:path').join(mockQueueDirectory, name));
    return {
      async execute(sql: string, args: string[] = []) {
        // The Node fixture exercises disk persistence. Native tests cover SQLCipher.
        if (sql === 'PRAGMA cipher_version') return {rows: [{cipher_version: 'test'}]};
        return {rows: db.prepare(sql).all(...args)};
      },
      close: () => db.close(),
    };
  },
}));

const mockWatch = jest.fn();
const mockAcknowledge = jest.fn();
jest.mock('../savedNoteEditQueue', () => ({hasNoteAuthorization: (...args: unknown[]) => mockWatch(...args), acknowledgeSavedNoteEdit: (...args: unknown[]) => mockAcknowledge(...args)}));

const owner = randomUUID();
const sample = {owner, ciphertext: 'AQID', snapshotId: randomUUID()};
const user = {id: owner, email: 'test@sifia.app', email_confirmed_at: '2026-11-28'};
const {privateKey, publicKey} = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
const point = publicKey.export({type: 'spki', format: 'der'}).subarray(-65);
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const send = jest.fn();
const originalFetch = global.fetch;
beforeEach(() => {
  mockQueueDirectory = mkdtempSync(join(tmpdir(), 'journal-practice-upload-'));
  jest.resetAllMocks();
  const pending = new Map<string, string>();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => pending.get(key) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {pending.set(key, value);});
  jest.mocked(AsyncStorage.removeItem).mockImplementation(async key => {pending.delete(key);});
  global.fetch = send;
  (supabase.auth.getSession as jest.Mock).mockResolvedValue({data: {session: {access_token: 'test-session'}}});
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user}});
  (archive.practiceDeviceProof as jest.Mock).mockImplementation(async (_, data, message) => ({
    publicKeyHex: point.toString('hex'), fingerprint: hash(point), digest: hash(Buffer.from(data, 'base64')),
    signatureDer: message ? sign('sha256', Buffer.from(message), privateKey).toString('hex') : '',
  }));
});
afterEach(() => { rmSync(mockQueueDirectory, {recursive: true, force: true}); });
afterAll(() => { global.fetch = originalFetch; });

it('signs fresh challenges and reuses the snapshot ID on retry', async () => {
  let challenge = '';
  const seen = new Set<string>();
  send.mockImplementation(async (url, request) => {
    expect(request.headers.Authorization).toBe('Bearer test-session');
    const body = JSON.parse(request.body);
    if (url.endsWith('/rpc/journal_cloud_request_prepare_challenge')) {
      expect(body.p_fingerprint).toBe('\\x' + hash(point));
      challenge = randomUUID();
      seen.add(challenge);
      return {ok: true, json: async () => challenge};
    }
    expect(url).toBe('https://journal-test.supabase.co/functions/v1/journal-cloud-prepare');
    expect(body.snapshotId).toBe(sample.snapshotId);
    expect(body.challengeId).toBe(challenge);
    const signed = JSON.stringify(['journal-cloud/prepare-snapshot/v1', 'journal-test', owner,
      challenge, sample.snapshotId, 3, hash(Buffer.from(sample.ciphertext, 'base64'))]);
    expect(verify('sha256', Buffer.from(signed), {key: publicKey, dsaEncoding: 'ieee-p1363'},
      Buffer.from(body.signatureHex, 'hex'))).toBe(true);
    return {ok: true, json: async () => ({status: 'prepared', snapshotId: sample.snapshotId})};
  });
  expect(await practiceFingerprint(sample)).toBe(hash(point));
  expect(send).not.toHaveBeenCalled();
  await expect(reservePracticeSnapshot(sample)).resolves.toBe(3);
  await expect(reservePracticeSnapshot(sample)).resolves.toBe(3);
  expect(seen.size).toBe(2);
});

it('stops before requesting a challenge for a different account', async () => {
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {...user, id: randomUUID()}}});
  await expect(reservePracticeSnapshot(sample)).rejects.toThrow('designated');
  expect(send).not.toHaveBeenCalled();
});

it('requires confirmation for the same backup', async () => {
  send.mockResolvedValueOnce({ok: true, json: async () => randomUUID()})
    .mockResolvedValueOnce({ok: true, json: async () => ({status: 'prepared', snapshotId: randomUUID()})});
  await expect(reservePracticeSnapshot(sample)).rejects.toThrow('did not confirm');
});

it('rejects truncated, negative and nonminimal DER integers', () => {
  for (const invalid of ['30060201010201', '3006020180020101', '300702020001020101']) {
    expect(() => rawPracticeSignature(invalid)).toThrow('encoding');
  }
});

it('sends the signed encrypted bytes and requires the server to verify their length', async () => {
  const challenge = randomUUID();
  let verifiedBytes = 3;
  send.mockImplementation(async (url, request) => {
    if (url.endsWith('/rpc/journal_cloud_request_prepare_challenge')) {
      return {ok: true, json: async () => challenge};
    }
    expect(url).toBe('https://journal-test.supabase.co/functions/v1/journal-cloud-practice-upload');
    const body = JSON.parse(request.body);
    expect(body.ciphertext).toBe(sample.ciphertext);
    const signed = JSON.stringify(['journal-cloud/upload-practice/v1', 'journal-test', owner,
      challenge, sample.snapshotId, 3, hash(Buffer.from(sample.ciphertext, 'base64'))]);
    expect(verify('sha256', Buffer.from(signed), {key: publicKey, dsaEncoding: 'ieee-p1363'},
      Buffer.from(body.signatureHex, 'hex'))).toBe(true);
    return {ok: true, json: async () => ({status: 'stored', snapshotId: sample.snapshotId, verifiedBytes})};
  });
  await expect(uploadSignedPracticeSnapshot(sample)).resolves.toBe(3);
  verifiedBytes = 2;
  await expect(uploadSignedPracticeSnapshot(sample)).rejects.toThrow('did not confirm');
});

jest.mock('../journalArchiveTransferProbe', () => ({restoreTransferredFixture: jest.fn()}));

function binaryReply(digest: string, id = sample.snapshotId) {
  const headers = new Map([['Content-Type', 'application/octet-stream'], ['X-Journal-SHA256', digest], ['X-Journal-Snapshot-Id', id]]);
  return {ok: true, headers, arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer};
}

it('sends binary archive bytes with a signed length and digest', async () => {
  const bytes = Buffer.alloc(50000, 42);
  const challenge = randomUUID();
  send.mockResolvedValueOnce({ok: true, json: async () => challenge}).mockImplementationOnce(async (_, request) => {
    expect(request.headers['Content-Type']).toBe('application/octet-stream');
    expect(Buffer.from(request.body)).toEqual(bytes);
    const proof = JSON.parse(request.headers['X-Journal-Proof']);
    const message = JSON.stringify(['journal-cloud/upload-practice/v1', 'journal-test', owner, challenge, sample.snapshotId, bytes.length, hash(bytes)]);
    expect(verify('sha256', Buffer.from(message), {key: publicKey, dsaEncoding: 'ieee-p1363'}, Buffer.from(proof.signatureHex, 'hex'))).toBe(true);
    return {ok: true, json: async () => ({status: 'stored', snapshotId: sample.snapshotId, verifiedBytes: bytes.length})};
  });
  await expect(uploadPracticePhotoArchive({...sample, ciphertext: bytes.toString('base64')})).resolves.toBe(bytes.length);
});

it('rejects a binary download for a different snapshot', async () => {
  send.mockResolvedValueOnce({ok: true, json: async () => randomUUID()})
    .mockResolvedValueOnce(binaryReply(hash(Buffer.from(sample.ciphertext, 'base64')), randomUUID()));
  await expect(downloadPracticePhotoArchive(sample.snapshotId)).rejects.toThrow('Unexpected practice photo response');
});

it('downloads by snapshot ID, authenticates locally, and reopens the entry', async () => {
  const challenge = randomUUID();
  const code = 'ab'.repeat(16);
  const digest = hash(Buffer.from(sample.ciphertext, 'base64'));
  jest.mocked(archive.cloudPracticeSnapshot).mockResolvedValue('authenticated practice document');
  jest.mocked(restoreTransferredFixture).mockResolvedValue('original entry');
  send.mockImplementation(async (url, request) => {
    expect(request.body).not.toContain(code);
    if (url.endsWith('/rpc/journal_cloud_request_prepare_challenge')) return {ok:true, json:async()=>challenge};
    expect(url).toBe('https://journal-test.supabase.co/functions/v1/journal-cloud-practice-download');
    const body = JSON.parse(request.body);
    const message = JSON.stringify(['journal-cloud/download-practice/v1','journal-test',owner,challenge,sample.snapshotId]);
    expect(verify('sha256', Buffer.from(message), {key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(body.signatureHex,'hex'))).toBe(true);
    return binaryReply(digest);
  });
  await expect(recoverSignedPracticeSnapshot(sample.snapshotId,code)).resolves.toBe('original entry');
  expect(archive.cloudPracticeSnapshot).toHaveBeenCalledWith(code,sample.ciphertext,false);
  expect(restoreTransferredFixture).toHaveBeenCalledWith('authenticated practice document');
});

it('stops before opening a downloaded archive with a mismatched digest', async () => {
  send.mockResolvedValueOnce({ok: true, json: async () => randomUUID()})
    .mockResolvedValueOnce(binaryReply('0'.repeat(64)));
  await expect(recoverSignedPracticeSnapshot(sample.snapshotId, 'ab'.repeat(16))).rejects.toThrow('digest');
  expect(archive.cloudPracticeSnapshot).not.toHaveBeenCalled();
  expect(restoreTransferredFixture).not.toHaveBeenCalled();
});

it('restores the latest backup with the recovery code and no source device ID', async () => {
  const challenge = randomUUID();
  const code = 'ab'.repeat(16);
  const digest = hash(Buffer.from(sample.ciphertext, 'base64'));
  send.mockImplementation(async (url, request) => {
    if (url.endsWith('/rpc/journal_cloud_request_prepare_challenge')) {
      return {ok: true, json: async () => challenge};
    }
    const body = JSON.parse(request.body);
    expect(body.snapshotId).toBe('latest');
    expect(request.body).not.toContain(code);
    const signed = JSON.stringify(['journal-cloud/download-practice/v1', 'journal-test', owner, challenge, 'latest']);
    expect(verify('sha256', Buffer.from(signed), {key: publicKey, dsaEncoding: 'ieee-p1363'},
      Buffer.from(body.signatureHex, 'hex'))).toBe(true);
    return binaryReply(digest);
  });
  jest.mocked(archive.cloudPracticeSnapshot).mockResolvedValue('verified latest');
  jest.mocked(restoreTransferredFixture).mockResolvedValue('second version');
  await expect(recoverSignedPracticeSnapshot('latest', code)).resolves.toBe('second version');
  expect(restoreTransferredFixture).toHaveBeenCalledWith('verified latest');
  expect(AsyncStorage.setItem).toHaveBeenCalledWith('journal:dev:last-verified-cloud-restore:v1:' + owner, sample.snapshotId);
});

it('lists backup dates using a signed request before the user chooses a version', async () => {
  const challenge = randomUUID();
  const versions = [{snapshotId: sample.snapshotId, createdAt: '2026-11-27T14:20:00Z', bytes: 2141}];
  send.mockResolvedValueOnce({ok: true, json: async () => challenge}).mockImplementationOnce(async (_url, request) => {
    const body = JSON.parse(request.body);
    expect(body.snapshotId).toBe('versions');
    const message = JSON.stringify(['journal-cloud/download-practice/v1', 'journal-test', owner, challenge, 'versions']);
    expect(verify('sha256', Buffer.from(message), {key: publicKey, dsaEncoding: 'ieee-p1363'},
      Buffer.from(body.signatureHex, 'hex'))).toBe(true);
    return {ok: true, json: async () => ({versions})};
  });
  await expect(listPracticeBackups()).resolves.toEqual(versions);
  expect(archive.cloudPracticeSnapshot).not.toHaveBeenCalled();
});

it('resumes an interrupted upload with its original ID and bytes after losing the in-memory sample', async () => {
  send.mockImplementationOnce(async () => {throw new Error('Offline');});
  const prepared = {...sample, entry: 'private sample text', recoveryCode: 'private recovery code'};
  await expect(uploadSignedPracticeSnapshot(prepared)).rejects.toThrow('Offline');
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
  await expect(uploadSignedPracticeSnapshot({...sample, snapshotId: randomUUID()})).rejects.toThrow('Resume the earlier');
  send.mockResolvedValueOnce({ok: true, json: async () => randomUUID()})
    .mockImplementationOnce(async (_url, req) => {
      const body = JSON.parse(req.body);
      expect(body.snapshotId).toBe(sample.snapshotId);
      expect(body.ciphertext).toBe(sample.ciphertext);
      return {ok: true, json: async () => ({status: 'stored', snapshotId: sample.snapshotId, verifiedBytes: 3})};
    });
  await expect(uploadSignedPracticeSnapshot()).resolves.toBe(3);
  await expect(uploadSignedPracticeSnapshot()).rejects.toThrow('no interrupted practice upload');
});

it('reopens a large queued photo after a lost acknowledgement and retries the exact binary snapshot', async () => {
  const bytes = Buffer.alloc(1925127, 42);
  let attempts = 0;
  send.mockImplementation(async (url, request) => {
    if (url.endsWith('/rpc/journal_cloud_request_prepare_challenge')) return {ok: true, json: async () => randomUUID()};
    attempts++;
    const proof = JSON.parse(request.headers['X-Journal-Proof']);
    expect(proof.snapshotId).toBe(sample.snapshotId);
    expect(hash(Buffer.from(request.body))).toBe(hash(bytes));
    if (attempts === 1) throw new Error('Acknowledgement lost');
    return {ok: true, json: async () => ({status: 'stored', snapshotId: sample.snapshotId, verifiedBytes: bytes.length})};
  });
  await expect(uploadPracticePhotoArchive({...sample, ciphertext: bytes.toString('base64')})).rejects.toThrow('Acknowledgement lost');
  (supabase.auth.getUser as jest.Mock).mockResolvedValueOnce({data: {user: {...user, id: randomUUID()}}});
  await expect(uploadSignedPracticeSnapshot()).rejects.toThrow('no interrupted practice upload');
  await expect(uploadSignedPracticeSnapshot({...sample, snapshotId: randomUUID()})).rejects.toThrow('Resume the earlier');
  await expect(uploadSignedPracticeSnapshot()).resolves.toBe(bytes.length);
  await expect(uploadSignedPracticeSnapshot()).rejects.toThrow('no interrupted practice upload');
  expect(attempts).toBe(2);
});

it('checks the foreground queue locally and only retries already queued bytes as their confirmed owner', async () => {
  const tester = {...user, id: 'cec56f15-6a72-428a-bf78-a7ac123b701b', email: 'journal-note-pair-qa-55@example.org'};
  const session = (account: typeof tester | null) =>
    (supabase.auth.getSession as jest.Mock).mockResolvedValue({data: {session: account && {user: account, access_token: 'test-session'}}});
  session(tester);
  await expect(resumePendingSavedNoteUpload(tester.id)).resolves.toBe(0);
  expect(supabase.auth.getUser).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();

  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: tester}});
  send.mockRejectedValueOnce(new Error('Offline'));
  const editRevision = randomUUID();
  await expect(uploadPracticePhotoArchive({...sample, owner: tester.id, editRevision})).rejects.toThrow('Offline');
  expect(mockAcknowledge).not.toHaveBeenCalled();
  send.mockClear();
  for (const account of [null, user, {...tester, email_confirmed_at: ''}, {...tester, email: 'other@example.org'}]) {
    session(account);
    await expect(resumePendingSavedNoteUpload(tester.id)).resolves.toBe(0);
  }
  expect(send).not.toHaveBeenCalled();
  session(tester);
  (supabase.auth.getUser as jest.Mock).mockResolvedValueOnce({data: {user}});
  await expect(resumePendingSavedNoteUpload(tester.id)).rejects.toThrow('designated cloud rehearsal account');
  expect(send).not.toHaveBeenCalled();

  send.mockResolvedValueOnce({ok: true, json: async () => randomUUID()})
    .mockImplementationOnce(async (_, request) => {
      expect(JSON.parse(request.headers['X-Journal-Proof']).snapshotId).toBe(sample.snapshotId);
      expect(Buffer.from(request.body).toString('base64')).toBe(sample.ciphertext);
      return {ok: true, json: async () => ({status: 'stored', snapshotId: sample.snapshotId, verifiedBytes: 3})};
    });
  const concurrent = await Promise.all([resumePendingSavedNoteUpload(tester.id), resumePendingSavedNoteUpload(tester.id)]);
  expect(concurrent.sort()).toEqual([0, 3]);
  expect(mockAcknowledge).toHaveBeenCalledTimes(1);
  expect(mockAcknowledge).toHaveBeenCalledWith(tester.id, editRevision);
  await expect(resumePendingSavedNoteUpload(tester.id)).resolves.toBe(0);
  expect(send).toHaveBeenCalledTimes(2);
});

it('finishes an interrupted legacy upload with its original ID before accepting a new one', async () => {
  const legacyKey = 'journal:dev:pending-cloud-upload:v1:' + owner;
  await AsyncStorage.setItem(legacyKey, JSON.stringify(sample));
  await expect(uploadSignedPracticeSnapshot({...sample, snapshotId: randomUUID()})).rejects.toThrow('Resume the earlier');
  send.mockResolvedValueOnce({ok: true, json: async () => randomUUID()})
    .mockImplementationOnce(async (_, req) => {
      const body = JSON.parse(req.body);
      expect(body.snapshotId).toBe(sample.snapshotId);
      expect(body.ciphertext).toBe(sample.ciphertext);
      return {ok: true, json: async () => ({status: 'stored', snapshotId: sample.snapshotId, verifiedBytes: 3})};
    });
  await expect(uploadSignedPracticeSnapshot()).resolves.toBe(3);
  expect(await AsyncStorage.getItem(legacyKey)).toBeNull();
});


it('marks only the backup reopened on this installation for the current account', async () => {
  const older = randomUUID();
  const key = 'journal:dev:last-verified-cloud-restore:v1:';
  await AsyncStorage.setItem(key + owner, older);
  const versions = [sample.snapshotId, older].map(snapshotId => ({snapshotId, createdAt: '2026-11-27T14:20:00Z', bytes: 2141}));
  send.mockImplementation(async url => url.endsWith('/rpc/journal_cloud_request_prepare_challenge')
    ? {ok: true, json: async () => randomUUID()}
    : {ok: true, json: async () => ({versions: versions.map(v => ({...v, lastRestoreCheckedHere: true}))})});
  await expect(listPracticeBackups()).resolves.toEqual([versions[0], {...versions[1], lastRestoreCheckedHere: true}]);
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {...user, id: randomUUID()}}});
  await expect(listPracticeBackups()).resolves.toEqual(versions);
});

it('keeps the previous restore check when a later download passes but the database fails to reopen', async () => {
  const previous = randomUUID();
  const key = 'journal:dev:last-verified-cloud-restore:v1:' + owner;
  await AsyncStorage.setItem(key, previous);
  send.mockResolvedValueOnce({ok: true, json: async () => randomUUID()})
    .mockResolvedValueOnce(binaryReply(hash(Buffer.from(sample.ciphertext, 'base64'))));
  jest.mocked(archive.cloudPracticeSnapshot).mockResolvedValue('verified archive');
  jest.mocked(restoreTransferredFixture).mockRejectedValueOnce(new Error('Could not reopen'));
  await expect(recoverSignedPracticeSnapshot('latest', 'ab'.repeat(16))).rejects.toThrow('Could not reopen');
  expect(await AsyncStorage.getItem(key)).toBe(previous);
});

it('pairs two installations using the public key copied from the new phone', async () => {
  const candidate = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
  const raw = candidate.publicKey.export({type: 'spki', format: 'der'}).subarray(-65);
  const challenge = randomUUID();
  send.mockResolvedValueOnce({ok: true, json: async () => challenge});
  const approverKey = await getPracticePairingKey();
  const invitation = await approvePracticeDevice(raw.toString('hex'));
  const message = Buffer.from(JSON.stringify(['journal-cloud/enroll-practice/v1', 'journal-test', owner,
    challenge, approverKey, raw.toString('hex')]));
  const approver = JSON.parse(invitation).approver;
  expect(verify('sha256', message, {key: publicKey, dsaEncoding: 'ieee-p1363'}, Buffer.from(approver.signatureHex, 'hex'))).toBe(true);
  (archive.practiceDeviceProof as jest.Mock).mockImplementation(async (_, data, text) => ({
    publicKeyHex: raw.toString('hex'), fingerprint: hash(raw), digest: hash(Buffer.from(data, 'base64')),
    signatureDer: text ? sign('sha256', Buffer.from(text), candidate.privateKey).toString('hex') : '',
  }));
  send.mockImplementationOnce(async (url, init) => {
    expect(url).toBe('https://journal-test.supabase.co/functions/v1/journal-cloud-practice-enroll');
    const body = JSON.parse(init.body);
    expect(body.approver).toEqual(approver);
    expect(body.challengeId).toBe(challenge);
    expect(verify('sha256', message, {key: candidate.publicKey, dsaEncoding: 'ieee-p1363'}, Buffer.from(body.candidate.signatureHex, 'hex'))).toBe(true);
    return {ok: true, json: async () => ({status: 'enrolled', fingerprint: hash(raw)})};
  });
  await expect(acceptPracticeApproval(invitation)).resolves.toBeUndefined();
  send.mockResolvedValueOnce({ok: false});
  await expect(acceptPracticeApproval(invitation)).rejects.toThrow('fresh approval');
  await expect(acceptPracticeApproval('invalid')).rejects.toThrow('Paste');
});

it('sends only the signed wrapper for hosted practice and checks the account and recovered fingerprint locally', async () => {
  const vaultId = randomUUID();
  const code = 'ac'.repeat(32);
  const wrapper = {vaultId, wrapped: '01' + 'bc'.repeat(72), fingerprint: 'fe'.repeat(32)};
  const native = jest.mocked(archive.practiceAccountVaultRecovery);
  native.mockResolvedValueOnce(JSON.stringify({...wrapper, code})).mockResolvedValue(wrapper.fingerprint);
  const created = await createHostedPracticeVault(vaultId);
  expect(native).toHaveBeenCalledWith(owner.replace(/-/g, ''), vaultId.replace(/-/g, ''), '', '', true);
  let challenge = '';
  send.mockImplementation(async (url, request) => {
    expect(request.body).not.toContain(code);
    if (url.endsWith('/rpc/journal_cloud_request_prepare_challenge')) {
      challenge = randomUUID();
      return {ok: true, json: async () => challenge};
    }
    expect(url).toMatch(/journal-cloud-practice-recovery$/);
    const body = JSON.parse(request.body);
    const saving = body.action === 'save';
    expect(body.wrapper).toEqual(saving ? wrapper : undefined);
    const parts = ['journal-cloud/vault-recovery/v1', 'journal-test', owner, challenge, body.action];
    if (saving) parts.push(vaultId, wrapper.wrapped, wrapper.fingerprint);
    expect(verify('sha256', Buffer.from(JSON.stringify(parts)), {key: publicKey, dsaEncoding: 'ieee-p1363'},
      Buffer.from(body.signatureHex, 'hex'))).toBe(true);
    return {ok: true, json: async () => saving ? {vaultId} : {wrapper}};
  });
  const localState = {...created.wrapper, code};
  await saveHostedPracticeVault(created.owner, localState, code);
  await expect(recoverHostedPracticeVault(code.match(/.{4}/g)!.join('-'))).resolves.toBe(vaultId);
  native.mockResolvedValueOnce('00'.repeat(32));
  await expect(recoverHostedPracticeVault(code)).rejects.toThrow('did not match');
  send.mockClear();
  await expect(saveHostedPracticeVault(randomUUID(), wrapper, code)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it.each([false, true])('recovers a replacement vault and keeps the saved code local (already enrolled %s)', async already => {
  const challengeId = randomUUID(), vaultId = randomUUID(), code = 'fc'.repeat(32);
  const wrapper = {vaultId, wrapped:'01' + '52'.repeat(72), fingerprint:'71'.repeat(32)};
  jest.mocked(archive.practiceRecoveryVerifier).mockResolvedValue('12'.repeat(32));
  jest.mocked(archive.practiceRecoverySignature).mockResolvedValue('17'.repeat(64));
  jest.mocked(archive.practiceAccountVaultRecovery).mockResolvedValue(wrapper.fingerprint);
  const ok = (payload: unknown) => ({ok:true,json:async () => payload});
  send.mockImplementation(async (url, request) => {
    expect(request.body).not.toContain(code);
    const body = JSON.parse(request.body);
    if (url.endsWith('/journal_cloud_request_prepare_challenge')) return ok(randomUUID());
    if (body.action === 'read') return ok({wrapper});
    expect(url).toBe('https://journal-test.supabase.co/functions/v1/journal-cloud-practice-replacement');
    if (body.action === 'challenge') return already ? {ok:false,status:403} : ok({challengeId,vaultId});
    const message = JSON.stringify(['journal-cloud/lost-device/v1','journal-test',owner,challengeId,vaultId,point.toString('hex')]);
    expect(archive.practiceRecoverySignature).toHaveBeenCalledWith(owner.replace(/-/g,''),vaultId.replace(/-/g,''),code,message);
    expect(verify('sha256',Buffer.from(message),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(body.signatureHex,'hex'))).toBe(true);
    return ok({enrolled:true});
  });
  await expect(recoverPracticeVaultAfterDeviceLoss(code)).resolves.toBe(vaultId);
  expect(archive.practiceRecoverySignature).toHaveBeenCalledTimes(already ? 0 : 1);
  expect(archive.practiceAccountVaultRecovery).toHaveBeenCalledWith(owner.replace(/-/g,''),vaultId.replace(/-/g,''),code,wrapper.wrapped,false);
});

it('keeps the vault code on the device and signs the cloud photo upload for its immutable ID', async () => {
  const code = '9b'.repeat(32);
  const vaultId = randomUUID();
  const wrapper = {vaultId, wrapped: '01' + 'ab'.repeat(72), fingerprint: 'de'.repeat(32)};
  const encrypted = Buffer.from('encrypted-test-photo');
  jest.mocked(archive.practiceVaultSnapshot).mockResolvedValue(JSON.stringify({ciphertext: encrypted.toString('base64')}));
  send.mockImplementation(async (url, req) => {
    expect(JSON.stringify(req)).not.toContain(code);
    if (url.endsWith('journal_cloud_request_prepare_challenge')) return {ok: true, json: async () => randomUUID()};
    if (url.endsWith('journal-cloud-practice-recovery')) return {ok: true, json: async () => ({wrapper})};
    expect(url).toMatch(/journal-cloud-practice-upload$/);
    expect(Buffer.from(req.body)).toEqual(encrypted);
    expect(JSON.parse(req.headers['X-Journal-Proof']).snapshotId).toBe(sample.snapshotId);
    return {ok: true, json: async () => ({status: 'stored', snapshotId: sample.snapshotId, verifiedBytes: encrypted.length})};
  });
  await expect(uploadVaultPracticePhoto(sample.snapshotId, code)).resolves.toEqual({snapshotId: sample.snapshotId, bytes: encrypted.length});
  expect(archive.practiceVaultSnapshot).toHaveBeenCalledWith(owner.replace(/-/g,''), vaultId.replace(/-/g,''),
    code, wrapper.wrapped, sample.snapshotId.replace(/-/g,''), '', true);
  await expect(recoverVaultPracticePhoto('latest', 'invalid')).rejects.toThrow('vault recovery code');
});

it.each(['journal-first-device-qa-26@example.org', 'journal-first-android-qa-31@example.org'])(
  'resumes first-phone confirmation after a lost reply for %s', async email => {
  const wrapper = {vaultId: randomUUID(), wrapped: '01' + 'de'.repeat(72), fingerprint: 'ce'.repeat(32)};
  const code = 'df'.repeat(32);
  const recoveryKey = generateKeyPairSync('ed25519');
  const verifier = Buffer.from(recoveryKey.publicKey.export({format: 'jwk'}).x!, 'base64url').toString('hex');
  const challengeId = randomUUID();
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {...user, email, email_confirmed_at: '2026-11-28'}}});
  jest.mocked(archive.practiceAccountVaultRecovery).mockImplementation(async (_owner, _vault, input, _wrapped, creating) => {
    if (creating) return JSON.stringify({...wrapper, code});
    if (input !== code) throw new Error('Wrong code');
    return wrapper.fingerprint;
  });
  jest.mocked(archive.practiceRecoveryVerifier).mockResolvedValue(verifier);
  jest.mocked(archive.practiceRecoverySignature).mockImplementation(async (_owner, _vault, _code, message) =>
    sign(null, Buffer.from(message), recoveryKey.privateKey).toString('hex'));
  const actions: string[] = [];
  send.mockImplementation(async (_url, request) => {
    const body = JSON.parse(request.body);
    expect(request.body).not.toContain(code);
    actions.push(body.action);
    if (body.action === 'challenge') return {ok: true, json: async () => ({challengeId})};
    const commitment = hash(Buffer.from(JSON.stringify([point.toString('hex'), wrapper.wrapped, wrapper.fingerprint, verifier])));
    const message = Buffer.from(JSON.stringify(['journal-cloud/first-device/v1', 'journal-test', owner, challengeId, wrapper.vaultId, commitment]));
    expect(verify('sha256', message, {key: publicKey, dsaEncoding: 'ieee-p1363'}, Buffer.from(body.signatureHex,'hex'))).toBe(true);
    expect(verify(null, message, recoveryKey.publicKey, Buffer.from(body.recoverySignatureHex,'hex'))).toBe(true);
    if (actions.length === 2) throw new Error('Lost response');
    return {ok: true, json: async () => ({vaultId: wrapper.vaultId})};
  });
  expect((await startFirstDeviceSetup(wrapper.vaultId)).code).toBe(code);
  await expect(finishFirstDeviceSetup(owner, wrapper, 'ab'.repeat(32))).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  await expect(finishFirstDeviceSetup(owner, wrapper, code)).rejects.toThrow('Lost response');
  const resumed = await startFirstDeviceSetup(randomUUID());
  expect(resumed).toEqual({owner, code: '', wrapper});
  expect(await finishFirstDeviceSetup(owner, resumed.wrapper, code)).toBe(wrapper.vaultId);
  expect(actions).toEqual(['challenge', 'confirm', 'confirm']);
  for (const [, value] of jest.mocked(AsyncStorage.setItem).mock.calls) expect(value).not.toContain(code);
});


it('requires a confirmed first-phone rehearsal account before creating a vault', async () => {
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {...user, email: 'journal-first-android-qa-31@example.org', email_confirmed_at: null}}});
  await expect(startFirstDeviceSetup(randomUUID())).rejects.toThrow('designated');
  expect(archive.practiceAccountVaultRecovery).not.toHaveBeenCalled();
});

it('requests a separate restore challenge after the first phone loses upload access', async () => {
  const challenge = randomUUID();
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {
    id: owner, email: 'journal-first-android-qa-31@example.org', email_confirmed_at: '2026-11-28',
  }}});
  send.mockResolvedValueOnce({ok: false, status: 403})
    .mockResolvedValueOnce({ok: true, json: async () => challenge})
    .mockResolvedValueOnce({ok: true, json: async () => ({versions: []})});

  await expect(listPracticeBackups(true)).resolves.toEqual([]);
  expect(send.mock.calls.map(([url]) => new URL(url).pathname + new URL(url).search)).toEqual([
    '/rest/v1/rpc/journal_cloud_request_prepare_challenge',
    '/rest/v1/rpc/journal_cloud_request_expired_restore_challenge',
    '/functions/v1/journal-cloud-practice-download?access=expired',
  ]);
  expect(JSON.parse(send.mock.calls[2][1].body)).toMatchObject({challengeId: challenge, snapshotId: 'versions'});
});

it('restores an existing sandbox purchase only for matching billing and Journal identities', async () => {
  const receipt = {store: 'APP_STORE', productIdentifier: 'app.journal.sifia.cloud.monthly', isSandbox: false};
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {...user, email: 'journal-first-device-qa-26@example.org', email_confirmed_at: '2026-11-28'}}});
  jest.mocked(billing.getAuthenticatedUserId).mockReturnValue(owner);
  jest.mocked(sdk.getAppUserID).mockResolvedValueOnce(randomUUID()).mockResolvedValue(owner);
  (sdk.getCustomerInfo as jest.Mock).mockResolvedValue({entitlements: {all: {journal_cloud: receipt}}});
  await expect(restorePracticeMonthlyPurchase()).rejects.toThrow('Journal account');
  await expect(restorePracticeMonthlyPurchase()).rejects.toThrow('sandbox purchase');
  expect(billing.restorePurchases).not.toHaveBeenCalled();
  receipt.isSandbox = true;
  (billing.restorePurchases as jest.Mock).mockResolvedValue({active: true});
  await expect(restorePracticeMonthlyPurchase()).resolves.toContain('restored the active');
  expect(billing.restorePurchases).toHaveBeenCalledTimes(1);
});

it('restores after a Play test resubscription only when the new receipt is sandbox monthly', async () => {
  const expired = {store: 'PLAY_STORE', productIdentifier: 'journal_cloud', productPlanIdentifier: 'monthly', isSandbox: true, isActive: false};
  const active = {...expired, isActive: true};
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {...user, email: 'journal-first-android-qa-31@example.org', email_confirmed_at: '2026-11-28'}}});
  jest.mocked(billing.getAuthenticatedUserId).mockReturnValue(owner);
  jest.mocked(sdk.getAppUserID).mockResolvedValue(owner);
  (billing.purchasePlan as jest.Mock).mockResolvedValue({productIdentifier: 'journal_cloud:monthly'});
  (billing.restorePurchases as jest.Mock).mockResolvedValue({active: true});
  for (const isSandbox of [false, true]) {
    (sdk.getCustomerInfo as jest.Mock)
      .mockResolvedValueOnce({entitlements: {all: {journal_cloud: expired}}})
      .mockResolvedValueOnce({entitlements: {active: {journal_cloud: {...active, isSandbox}}}});
    if (isSandbox) await expect(restorePracticeMonthlyPurchase(true)).resolves.toContain('restored the active');
    else await expect(restorePracticeMonthlyPurchase(true)).rejects.toThrow('Google Play sandbox purchase');
  }
  expect(billing.purchasePlan).toHaveBeenCalledWith('monthly');
  expect(billing.restorePurchases).toHaveBeenCalledTimes(1);
});

describe('annual sandbox checkout and restore', () => {
  beforeEach(() => {
    (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {...user, email: 'journal-first-device-qa-26@example.org', email_confirmed_at: '2026-11-28'}}});
    jest.mocked(billing.getAuthenticatedUserId).mockReturnValue(owner);
    jest.mocked(sdk.getAppUserID).mockResolvedValue(owner);
    (billing.restorePurchases as jest.Mock).mockResolvedValue({active: true});
  });
  const apple = {store: 'APP_STORE', productIdentifier: 'app.journal.sifia.cloud.monthly', isSandbox: true, isActive: false};
  const play = {store: 'PLAY_STORE', productIdentifier: 'journal_cloud', productPlanIdentifier: 'monthly', isSandbox: true, isActive: false};
  function previous(receipt: object) {
    (sdk.getCustomerInfo as jest.Mock).mockResolvedValueOnce({entitlements: {all: {journal_cloud: receipt}}});
  }
  it.each(['ios', 'android'] as const)('buys annual once and restores it on %s', async platform => {
    const isApple = platform === 'ios';
    const productIdentifier = isApple ? 'app.journal.sifia.cloud.annual' : 'journal_cloud:annual';
    const active = {...(isApple ? {...apple, productIdentifier} : {...play, productPlanIdentifier: 'annual'}), isActive: true};
    (billing.purchasePlan as jest.Mock).mockResolvedValue({productIdentifier});
    for (const receipt of [isApple ? apple : play, active]) {
      previous(receipt);
      (sdk.getCustomerInfo as jest.Mock).mockResolvedValueOnce({entitlements: {active: {journal_cloud: active}}});
      await expect(checkPracticeAnnualPurchase(platform)).resolves.toContain('annual Journal Cloud sandbox subscription was restored');
    }
    expect(billing.purchasePlan).toHaveBeenCalledTimes(1);
    expect(billing.purchasePlan).toHaveBeenCalledWith('annual');
  });
  it('blocks purchases with an active monthly plan, production receipt, wrong store or changed identity', async () => {
    for (const receipt of [{...apple, isActive: true}, {...apple, isSandbox: false}, play]) {
      previous(receipt);
      await expect(checkPracticeAnnualPurchase('ios')).rejects.toThrow();
    }
    previous(apple);
    jest.mocked(sdk.getAppUserID).mockResolvedValueOnce(owner).mockResolvedValueOnce(randomUUID());
    await expect(checkPracticeAnnualPurchase('ios')).rejects.toThrow('account changed');
    expect(billing.purchasePlan).not.toHaveBeenCalled();
    expect(billing.restorePurchases).not.toHaveBeenCalled();
  });
  it('rejects a restored entitlement from a different plan', async () => {
    previous(play);
    (billing.purchasePlan as jest.Mock).mockResolvedValue({productIdentifier: 'journal_cloud:annual'});
    (sdk.getCustomerInfo as jest.Mock).mockResolvedValueOnce({entitlements: {active: {journal_cloud: {...play, isActive: true}}}});
    await expect(checkPracticeAnnualPurchase('android')).rejects.toThrow('did not restore');
  });
  const activeAnnual = {...play, productPlanIdentifier: 'annual', isActive: true};
  function restoredReceipt(receipt: object) {
    (sdk.getCustomerInfo as jest.Mock).mockResolvedValueOnce({entitlements: {active: {journal_cloud: receipt}}});
  }
  it.each([true, false])('checks the store without opening checkout when the previous monthly active flag is %s', async isActive => {
    previous({...play, isActive});
    restoredReceipt(activeAnnual);
    await expect(checkPracticeAnnualPurchase('android', true)).resolves.toContain('was restored');
    expect(billing.purchasePlan).not.toHaveBeenCalled();
    expect(billing.restorePurchases).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])('verifies the annual receipt after a cancelled callback with active annual access %s', async active => {
    previous(play);
    (billing.purchasePlan as jest.Mock).mockRejectedValue(Object.assign(new Error('Cancelled'), {userCancelled: true}));
    restoredReceipt(active ? activeAnnual : {...play, isActive: true});
    const result = checkPracticeAnnualPurchase('android');
    if (active) await expect(result).resolves.toContain('was restored');
    else await expect(result).rejects.toThrow('no active annual sandbox subscription');
    expect(billing.purchasePlan).toHaveBeenCalledTimes(1);
  });
  it('preserves an unexpected checkout error', async () => {
    previous(play);
    (billing.purchasePlan as jest.Mock).mockRejectedValue(new Error('Store unavailable'));
    await expect(checkPracticeAnnualPurchase('android')).rejects.toThrow('Store unavailable');
    expect(billing.restorePurchases).not.toHaveBeenCalled();
  });
});

it('drops an interrupted automatic upload on retry if the owner stopped watching that note', async () => {
  const tester = {...user, id: 'cec56f15-6a72-428a-bf78-a7ac123b701b', email: 'journal-note-pair-qa-55@example.org'};
  (supabase.auth.getSession as jest.Mock).mockResolvedValue({data: {session: {user: tester, access_token: 'test'}}});
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: tester}});
  const authorization = randomUUID();
  mockWatch.mockResolvedValueOnce(true).mockResolvedValue(false);
  send.mockRejectedValueOnce(new Error('Offline'));
  await expect(uploadPracticePhotoArchive({...sample, owner: tester.id, editRevision: randomUUID(), authorization})).rejects.toThrow('Offline');
  send.mockClear();
  await expect(resumePendingSavedNoteUpload(tester.id)).resolves.toBe(0);
  await expect(resumePendingSavedNoteUpload(tester.id)).resolves.toBe(0);
  expect(send).not.toHaveBeenCalled();
  expect(mockAcknowledge).not.toHaveBeenCalled();
});

it('serializes a history read and a backup that use the same device challenge', async () => {
  let outstanding: string | undefined;
  send.mockImplementation(async (url, request) => {
    if (url.endsWith('/rpc/journal_cloud_request_prepare_challenge')) {
      expect(outstanding).toBeUndefined();
      outstanding = randomUUID();
      return {ok: true, json: async () => outstanding};
    }
    expect(JSON.parse(request.body).challengeId).toBe(outstanding);
    outstanding = undefined;
    const result = url.endsWith('/journal-cloud-practice-download') ? {versions: []}
      : {status: 'prepared', snapshotId: sample.snapshotId};
    return {ok: true, json: async () => result};
  });
  await expect(Promise.all([reservePracticeSnapshot(sample), listPracticeBackups()])).resolves.toEqual([3, []]);
});
