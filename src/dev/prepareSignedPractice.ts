import {firstDeviceRecord, readFirstDeviceRecord, validRecoveryWrapper, type RecoveryWrapper} from './firstDeviceVaultRecord';
import {createJournalMutationCoordinator} from '../storage/journalMutationCoordinator';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {fromByteArray, toByteArray} from 'base64-js';
import {isSavedNotePracticeAccount} from './savedNotePracticeAccount';
import {openPracticeUploadQueue} from './practiceUploadQueue';
import {getEnvironmentConfig} from '../config/environment';
import {restoreTransferredFixture} from './journalArchiveTransferProbe';
import archive from '../native/NativeJournalArchiveCrypto';
import {supabase} from '../services/supabaseClient';

// Device pairing and backup rehearsals use this confirmed test account.
const qaEmail = 'test@sifia.app';
const firstDeviceQA = 'journal-first-device-qa-26@example.org';
const androidFirstDeviceQA = 'journal-first-android-qa-31@example.org';
const pairedScope = 'saved-note-pair';
const firstSetupScope = 'first-device-registration';
const maxPhotoArchiveBytes = 2 * 1024 * 1024;
type Practice = {owner: string; ciphertext: string; snapshotId: string; editRevision?: string; authorization?: string};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function rehearsalSession(expectedOwner?: string, email = qaEmail) {
  if (!__DEV__) throw new Error('Development build required.');
  const {data} = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sign in with the cloud rehearsal account.');
  const {data: verified, error} = await supabase.auth.getUser(token);
  const owner = verified.user?.id;
  const verifiedEmail = verified.user?.email;
  const confirmed = Boolean(verified.user?.email_confirmed_at);
  const billingTester = confirmed && (verifiedEmail === firstDeviceQA || verifiedEmail === androidFirstDeviceQA);
  const savedNoteTester = isSavedNotePracticeAccount(verified.user);
  let matchesAccount = verifiedEmail === email;
  if (email === firstDeviceQA) matchesAccount = billingTester;
  if (email === pairedScope) matchesAccount = savedNoteTester || (verifiedEmail === qaEmail && confirmed);
  if (email === firstSetupScope) matchesAccount = billingTester || savedNoteTester;
  if (error || !owner || !uuid.test(owner) || (expectedOwner !== undefined && owner !== expectedOwner) || !matchesAccount) {
    throw new Error('Use the designated cloud rehearsal account.');
  }
  return {token, owner};
}

async function sandboxBillingSession() {
  const {owner} = await rehearsalSession(undefined, firstDeviceQA);
  const {journalCloudBillingService: billing} = require('../services/journalCloudBillingService') as typeof import('../services/journalCloudBillingService');
  const {default: purchases} = require('react-native-purchases') as typeof import('react-native-purchases');
  const matchesOwner = async () =>
    billing.getAuthenticatedUserId() === owner && await purchases.getAppUserID() === owner;
  if (!await matchesOwner()) throw new Error('Sign in with the Journal account used for the test purchase.');
  return {billing, purchases, matchesOwner};
}

export async function restorePracticeMonthlyPurchase(resubscribeOnPlay = false): Promise<string> {
  const {billing, purchases, matchesOwner} = await sandboxBillingSession();
  const receipt = (await purchases.getCustomerInfo()).entitlements.all.journal_cloud;
  const monthly = receipt?.store === 'APP_STORE'
    ? receipt.productIdentifier === 'app.journal.sifia.cloud.monthly'
    : receipt?.store === 'PLAY_STORE' && receipt.productIdentifier === 'journal_cloud' && receipt.productPlanIdentifier === 'monthly';
  if (!receipt?.isSandbox || !monthly) throw new Error('This check requires the existing monthly sandbox purchase.');
  if (!await matchesOwner()) throw new Error('The signed-in account changed. Reopen the check.');
  if (resubscribeOnPlay && !receipt.isActive) {
    if (receipt.store !== 'PLAY_STORE') throw new Error('A previous Google Play test purchase is required.');
    const purchase = await billing.purchasePlan('monthly');
    if (!await matchesOwner()) throw new Error('The signed-in account changed. Reopen the check.');
    const active = (await purchases.getCustomerInfo()).entitlements.active.journal_cloud;
    if (purchase.productIdentifier !== 'journal_cloud:monthly' || !active?.isSandbox ||
        active.store !== 'PLAY_STORE' || active.productIdentifier !== 'journal_cloud' ||
        active.productPlanIdentifier !== 'monthly') throw new Error('An active monthly Google Play sandbox purchase is required.');
    if (!await matchesOwner()) throw new Error('The signed-in account changed. Reopen the check.');
  }
  const result = await billing.restorePurchases();
  if (!await matchesOwner()) throw new Error('The signed-in account changed. Reopen the check.');
  return result.active
    ? 'The store restored the active Journal Cloud subscription for this test account.'
    : 'The store returned no active Journal Cloud subscription for this test account.';
}

export async function checkPracticeAnnualPurchase(platform: 'ios' | 'android', restoreOnly = false): Promise<string> {
  const {billing, purchases, matchesOwner} = await sandboxBillingSession();
  const expectedStore = platform === 'ios' ? 'APP_STORE' : 'PLAY_STORE';
  const annual = platform === 'ios' ? 'app.journal.sifia.cloud.annual' : 'journal_cloud:annual';
  const monthly = platform === 'ios' ? 'app.journal.sifia.cloud.monthly' : 'journal_cloud:monthly';
  type Receipt = Awaited<ReturnType<typeof purchases.getCustomerInfo>>['entitlements']['all'][string];
  function sandboxProduct(receipt?: Receipt) {
    if (!receipt?.isSandbox || receipt.store !== expectedStore) return undefined;
    return platform === 'ios' ? receipt.productIdentifier : `${receipt.productIdentifier}:${receipt.productPlanIdentifier}`;
  }

  // Sandbox renewals and expirations can occur between cached SDK reads.
  await purchases.invalidateCustomerInfoCache();
  const previous = (await purchases.getCustomerInfo()).entitlements.all.journal_cloud;
  const previousProduct = sandboxProduct(previous);
  if (previousProduct !== annual && previousProduct !== monthly) throw new Error('An existing Journal Cloud sandbox purchase from this store is required.');
  if (!restoreOnly && previous.isActive && previousProduct === monthly) {
    const end = previous.expirationDate ? new Date(previous.expirationDate) : null;
    const timing = end && Number.isFinite(end.getTime()) ? ` This test period ends at ${end.toLocaleTimeString()}.` : '';
    throw new Error(`The monthly test subscription is still active.${timing} Retry after it expires.`);
  }
  if (!await matchesOwner()) throw new Error('The signed-in account changed. Reopen the check.');
  let reportedCancellation = false;
  if (!restoreOnly && !previous.isActive) {
    try {
      const purchase = await billing.purchasePlan('annual');
      if (purchase.productIdentifier !== annual) throw new Error('The store returned a different plan.');
    } catch (error) {
      // Play may report cancellation when its preference sheet closes after payment.
      if (!error || typeof error !== 'object' || !('userCancelled' in error) || error.userCancelled !== true) throw error;
      reportedCancellation = true;
    }
  }
  if (!await matchesOwner()) throw new Error('The signed-in account changed. Reopen the check.');
  const restored = await billing.restorePurchases();
  const receipt = (await purchases.getCustomerInfo()).entitlements.active.journal_cloud;
  if (!await matchesOwner()) throw new Error('The signed-in account changed. Reopen the check.');
  if (!restored.active || sandboxProduct(receipt) !== annual) {
    if (reportedCancellation) throw new Error('Checkout was cancelled and the store returned no active annual sandbox subscription.');
    throw new Error('The store did not restore an active annual sandbox subscription.');
  }
  return 'The annual Journal Cloud sandbox subscription was restored for this test account.';
}

// Apple Security and Android Keystore return DER. Web Crypto expects two
// unsigned 32-byte coordinates, including leading zeroes for small integers.
export function rawPracticeSignature(der: string): string {
  const invalid = () => new Error('Invalid device signature encoding.');
  if (!/^(?:[0-9a-f]{2}){8,72}$/.test(der) || der.slice(0, 2) !== '30'
      || parseInt(der.slice(2, 4), 16) !== der.length / 2 - 2) throw invalid();
  let offset = 4;
  function integer() {
    if (der.slice(offset, offset + 2) !== '02') throw invalid();
    const length = parseInt(der.slice(offset + 2, offset + 4), 16);
    offset += 4;
    let value = der.slice(offset, offset + 2 * length);
    if (!length || length > 33 || value.length !== 2 * length || parseInt(value.slice(0, 2), 16) >= 128) throw invalid();
    offset += value.length;
    if (value.startsWith('00')) {
      if (length === 1 || parseInt(value.slice(2, 4), 16) < 128) throw invalid();
      value = value.slice(2);
    }
    if (value.length > 64) throw invalid();
    return value.padStart(64, '0');
  }
  const signature = integer() + integer();
  if (offset !== der.length) throw invalid();
  return signature;
}

export async function practiceFingerprint(sample: Practice) {
  await rehearsalSession(sample.owner);
  return (await archive.practiceDeviceProof(sample.owner, sample.ciphertext, '')).fingerprint;
}

export async function reservePracticeSnapshot(sample: Practice) {
  return submitPracticeSnapshot(sample, false);
}

// One in-flight practice upload per installation. Persist only the ciphertext and
// its immutable ID before requesting a reservation. A server confirmation can be
// lost after the write, so an interrupted upload must retry the identical bytes.
let uploading = false;
export function uploadSignedPracticeSnapshot(sample?: Practice) {
  return uploadQueuedPractice(sample, false, sample ? qaEmail : pairedScope);
}

export function uploadPracticePhotoArchive(sample: Practice) {
  return uploadQueuedPractice(sample, true, pairedScope);
}

export async function resumePendingSavedNoteUpload(expectedOwner: string) {
  if (!__DEV__ || uploading) return 0;
  const {data} = await supabase.auth.getSession();
  const user = data.session?.user;
  if (user?.id !== expectedOwner || !isSavedNotePracticeAccount(user)) return 0;
  return uploadQueuedPractice(undefined, true, pairedScope, expectedOwner);
}

function checkPendingBytes(id: unknown, ciphertext: unknown, binary: boolean) {
  const limit = binary ? maxPhotoArchiveBytes : 16384;
  if (typeof id !== 'string' || !uuid.test(id) || typeof ciphertext !== 'string' ||
      !ciphertext.length || ciphertext.length > 4 * Math.ceil(limit / 3)) {
    throw new Error('The pending practice backup could not be read.');
  }
  const bytes = toByteArray(ciphertext);
  if (!bytes.length || bytes.length > limit || fromByteArray(bytes) !== ciphertext) {
    throw new Error('The pending practice backup has invalid encrypted bytes.');
  }
}

async function uploadQueuedPractice(sample: Practice | undefined, binary: boolean, email = qaEmail, resumeOwner?: string) {
  if (uploading && resumeOwner) return 0;
  if (uploading) throw new Error('A practice upload is already running.');
  uploading = true;
  try {
    // A foreground check reads only this device until it finds pending ciphertext.
    // submitPracticeSnapshot verifies the current owner before every network upload.
    const owner = resumeOwner ?? (await rehearsalSession(sample?.owner, email)).owner;
    if (sample) checkPendingBytes(sample.snapshotId, sample.ciphertext, binary);
    const legacyKey = 'journal:dev:pending-cloud-upload:v1:' + owner;
    const saved = await AsyncStorage.getItem(legacyKey);
    // Finish an interrupted upload from a previous build before accepting another.
    if (saved !== null) {
      const pending = JSON.parse(saved);
      checkPendingBytes(pending?.snapshotId, pending?.ciphertext, false);
      if (sample && (pending.snapshotId !== sample.snapshotId || pending.ciphertext !== sample.ciphertext)) {
        throw new Error('Resume the earlier practice upload first.');
      }
      const bytes = await submitPracticeSnapshot({owner, snapshotId: pending.snapshotId, ciphertext: pending.ciphertext}, true, false, email);
      await AsyncStorage.removeItem(legacyKey);
      return bytes;
    }
    const db = await openPracticeUploadQueue();
    try {
      if (sample) {
        await db.execute('INSERT INTO pending (owner,snapshotId,ciphertext,binary,editRevision,authorization) VALUES (?,?,?,?,?,?) ON CONFLICT(owner) DO NOTHING',
          [owner, sample.snapshotId, sample.ciphertext, binary ? 1 : 0, sample.editRevision ?? null, sample.authorization ?? null]);
      }
      const [row] = (await db.execute('SELECT snapshotId,ciphertext,binary,editRevision,authorization FROM pending WHERE owner=?', [owner])).rows;
      if (!row && resumeOwner) return 0;
      if (!row) throw new Error('There is no interrupted practice upload on this device.');
      const {snapshotId, ciphertext} = row;
      if (typeof snapshotId !== 'string' || typeof ciphertext !== 'string' || (row.binary !== 0 && row.binary !== 1)) {
        throw new Error('The pending practice backup could not be read.');
      }
      checkPendingBytes(snapshotId, ciphertext, row.binary === 1);
      if (sample && (snapshotId !== sample.snapshotId || ciphertext !== sample.ciphertext)) {
        throw new Error('Resume the earlier practice upload first.');
      }
      if (typeof row.authorization === 'string') {
        const {hasNoteAuthorization}: typeof import('./savedNoteEditQueue') = require('./savedNoteEditQueue');
        if (!await hasNoteAuthorization(owner, row.authorization)) {
          await db.execute('DELETE FROM pending WHERE owner=? AND snapshotId=? AND authorization=?', [owner, snapshotId, row.authorization]);
          if (sample) throw new Error('Automatic backup permission changed.');
          return 0;
        }
      }
      const bytes = await submitPracticeSnapshot({owner, snapshotId, ciphertext}, true, row.binary === 1, email);
      if (typeof row.editRevision === 'string') {
        const {acknowledgeSavedNoteEdit}: typeof import('./savedNoteEditQueue') = require('./savedNoteEditQueue');
        await acknowledgeSavedNoteEdit(owner, row.editRevision);
      }
      await db.execute('DELETE FROM pending WHERE owner=? AND snapshotId=? AND ciphertext=?', [owner, snapshotId, ciphertext]);
      return bytes;
    } finally {
      db.close();
    }
  } finally {
    uploading = false;
  }
}

// The server keeps one outstanding challenge per device. A history read must
// wait until an upload has used its challenge, including after a network error.
const deviceRequests = createJournalMutationCoordinator();
function withDeviceRequest<Args extends unknown[], Result>(request: (...args: Args) => Promise<Result>) {
  return (...args: Args) => deviceRequests.runExclusive(() => request(...args));
}

const submitPracticeSnapshot = withDeviceRequest(async (sample: Practice, upload: boolean, binary = false, email = qaEmail) => {
  const {owner, audience, identity, headers, url, challenge} = await requestPracticeChallenge(sample.snapshotId, sample.ciphertext, sample.owner, email);
  const encrypted = toByteArray(sample.ciphertext);
  const bytes = encrypted.length;
  if (binary && (bytes > maxPhotoArchiveBytes || !bytes)) throw new Error('Unexpected practice photo archive size.');
  const operation = upload ? 'journal-cloud/upload-practice/v1' : 'journal-cloud/prepare-snapshot/v1';
  const message = JSON.stringify([operation, audience, owner,
    challenge, sample.snapshotId, bytes, identity.digest]);
  const signed = await archive.practiceDeviceProof(sample.owner, sample.ciphertext, message);
  if (signed.publicKeyHex !== identity.publicKeyHex || signed.digest !== identity.digest) {
    throw new Error('The device key or practice archive changed. Prepare a new sample.');
  }
  const endpoint = upload ? 'journal-cloud-practice-upload' : 'journal-cloud-prepare';
  const proof = {
    publicKeyHex: signed.publicKeyHex, signatureHex: rawPracticeSignature(signed.signatureDer),
    challengeId: challenge, snapshotId: sample.snapshotId, ciphertextBytes: bytes, manifestSha256: signed.digest,
  };
  const result = await fetch(url + '/functions/v1/' + endpoint, {
    method: 'POST',
    headers: binary ? {...headers, 'Content-Type': 'application/octet-stream', 'X-Journal-Proof': JSON.stringify(proof)} : headers,
    body: binary ? encrypted : JSON.stringify({...proof, ...(upload ? {ciphertext: sample.ciphertext} : {})}),
  });
  if (!result.ok) throw new Error('Request unconfirmed. Retry with this same practice entry.');
  const confirmation = await result.json();
  if (confirmation?.status !== (upload ? 'stored' : 'prepared') || confirmation.snapshotId !== sample.snapshotId
    || (upload && confirmation.verifiedBytes !== bytes)) {
    throw new Error('The server did not confirm this practice entry.');
  }
  await rehearsalSession(sample.owner, email);
  return bytes;
});

async function requestPracticeChallenge(snapshotId: string, ciphertext: string, expectedOwner?: string, email = qaEmail) {
  if (!uuid.test(snapshotId) && (!['latest', 'versions'].includes(snapshotId) || ciphertext !== '')) throw new Error('Invalid rehearsal configuration.');
  const {owner, audience, headers, url} = await practiceConnection(expectedOwner, email);
  return requestDeviceChallenge(owner, audience, headers, url, ciphertext);
}

async function practiceConnection(expectedOwner?: string, email = qaEmail) {
  const {token, owner} = await rehearsalSession(expectedOwner, email);
  const env = getEnvironmentConfig();
  const audience = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/.exec(env.SUPABASE_URL)?.[1];
  if (!audience) throw new Error('Invalid rehearsal configuration.');
  const url = env.SUPABASE_URL.replace(/\/$/, '');
  const headers = {Authorization: 'Bearer ' + token, apikey: env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json'};
  return {owner, audience, headers, url};
}

async function requestDeviceChallenge(owner: string, audience: string, headers: Record<string, string>, url: string, ciphertext: string, allowExpiredRead = false) {
  const identity = await archive.practiceDeviceProof(owner, ciphertext, '');
  const request = {method: 'POST', headers, body: JSON.stringify({p_fingerprint: '\\x' + identity.fingerprint})};
  let response = await fetch(url + '/rest/v1/rpc/journal_cloud_request_prepare_challenge', request);
  const expiredRead = allowExpiredRead && response.status === 403;
  if (expiredRead) {
    response = await fetch(url + '/rest/v1/rpc/journal_cloud_request_expired_restore_challenge', request);
  }
  if (!response.ok) throw new Error('Check the test device enrollment and its temporary cloud access, then retry.');
  const challenge: unknown = await response.json();
  if (typeof challenge !== 'string' || !uuid.test(challenge)) throw new Error('Unexpected device challenge.');
  return {owner, audience, identity, headers, url, challenge, expiredRead};
}

const signedPracticeRead = withDeviceRequest(async (snapshotId: string, binary = false, email = qaEmail) => {
  const {owner, audience, headers, url} = await practiceConnection(undefined, email);
  const {identity, challenge, expiredRead} = await requestDeviceChallenge(owner, audience, headers, url, '', email === firstDeviceQA);
  const message = JSON.stringify(['journal-cloud/download-practice/v1', audience, owner, challenge, snapshotId]);
  const device = await archive.practiceDeviceProof(owner, '', message);
  if (identity.publicKeyHex !== device.publicKeyHex) throw new Error('The practice device key changed.');
  const response = await fetch(url + '/functions/v1/journal-cloud-practice-download' + (expiredRead ? '?access=expired' : ''), {
    method: 'POST', headers: binary ? {...headers, Accept: 'application/octet-stream'} : headers, body: JSON.stringify({challengeId: challenge, snapshotId,
      publicKeyHex: device.publicKeyHex, signatureHex: rawPracticeSignature(device.signatureDer)}),
  });
  if (!response.ok) throw new Error('The signed practice download was not confirmed.');
  return {owner, response};
});

const lastRestoreKey = (owner: string) => 'journal:dev:last-verified-cloud-restore:v1:' + owner;
export type PracticeBackupVersion = {snapshotId: string; createdAt: string; bytes: number; lastRestoreCheckedHere?: true};

export async function listPracticeBackups(firstPhone = false): Promise<PracticeBackupVersion[]> {
  const email = firstPhone ? firstDeviceQA : pairedScope;
  const {owner, response} = await signedPracticeRead('versions', false, email);
  const data = await response.json();
  if (!Array.isArray(data?.versions) || data.versions.length > 10 || !data.versions.every((v: PracticeBackupVersion) =>
    typeof v?.snapshotId === 'string' && uuid.test(v.snapshotId) && typeof v.createdAt === 'string' &&
    Number.isFinite(Date.parse(v.createdAt)) && Number.isSafeInteger(v.bytes) && v.bytes > 0 && v.bytes <= maxPhotoArchiveBytes)) {
    throw new Error('Unexpected backup history.');
  }
  // History remains available if the device cannot read its optional verification marker.
  const lastVerified = await AsyncStorage.getItem(lastRestoreKey(owner)).catch(() => null);
  await rehearsalSession(owner, email);
  return data.versions.map(({snapshotId, createdAt, bytes}: PracticeBackupVersion) => ({
    snapshotId, createdAt, bytes, ...(lastVerified === snapshotId ? {lastRestoreCheckedHere: true} : {}),
  }));
}

export async function recoverSignedPracticeSnapshot(snapshotId: string, recoveryCode: string) {
  if (!/^[a-f0-9]{32}$/.test(recoveryCode)) throw new Error('Enter the practice recovery code.');
  if (snapshotId !== 'latest' && !uuid.test(snapshotId)) throw new Error('Invalid practice snapshot ID.');
  const {owner, ciphertext, returnedId} = await readPracticePhotoArchive(snapshotId);
  return verifyRestoredPracticeBackup(owner, returnedId, () => archive.cloudPracticeSnapshot(recoveryCode, ciphertext, false));
}

async function verifyRestoredPracticeBackup(owner: string, returnedId: string, openDocument: () => Promise<string>, email = qaEmail) {
  const document = await openDocument();
  await rehearsalSession(owner, email);
  let entry: string;
  if (document.includes('\n')) {
    const {verifyCloudPhotoRestore} = require('./journalStreamingSnapshotRestore') as typeof import('./journalStreamingSnapshotRestore');
    entry = await verifyCloudPhotoRestore(document, openDocument);
  } else {
    entry = await restoreTransferredFixture(document);
  }
  await rehearsalSession(owner, email);
  try {
    await AsyncStorage.setItem(lastRestoreKey(owner), returnedId);
  } catch {
    throw new Error('The backup reopened successfully, but this device could not save its verification status.');
  }
  return entry;
}

export async function downloadPracticePhotoArchive(snapshotId: string) {
  return (await readPracticePhotoArchive(snapshotId)).ciphertext;
}

async function readPracticePhotoArchive(snapshotId: string, email = qaEmail) {
  if (snapshotId !== 'latest' && !uuid.test(snapshotId)) throw new Error('Invalid practice snapshot ID.');
  const {owner, response} = await signedPracticeRead(snapshotId, true, email);
  const digest = response.headers.get('X-Journal-SHA256');
  const returnedId = response.headers.get('X-Journal-Snapshot-Id');
  if (!returnedId || !uuid.test(returnedId) || (snapshotId !== 'latest' && returnedId !== snapshotId) || !digest || !/^[a-f0-9]{64}$/.test(digest) ||
      response.headers.get('Content-Type')?.split(';')[0] !== 'application/octet-stream') {
    throw new Error('Unexpected practice photo response.');
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > maxPhotoArchiveBytes) throw new Error('Unexpected practice photo archive size.');
  const encoded = fromByteArray(bytes);
  if ((await archive.practiceDeviceProof(owner, encoded, '')).digest !== digest) {
    throw new Error('The downloaded photo archive differs from its stored digest.');
  }
  await rehearsalSession(owner, email);
  return {owner, ciphertext: encoded, returnedId};
}

const enrollmentPublicKey = /^04[0-9a-f]{128}$/;
function enrollmentMessage(owner: string, audience: string, challenge: string, approver: string, candidate: string) {
  if (!uuid.test(challenge) || !enrollmentPublicKey.test(approver) || !enrollmentPublicKey.test(candidate) || approver === candidate) {
    throw new Error('Pair two different practice installations.');
  }
  return JSON.stringify(['journal-cloud/enroll-practice/v1', audience, owner, challenge, approver, candidate]);
}

export async function getPracticePairingKey() {
  const {owner} = await rehearsalSession(undefined, pairedScope);
  const identity = await archive.practiceDeviceProof(owner, '', '');
  await rehearsalSession(owner, pairedScope);
  return identity.publicKeyHex;
}

export async function approvePracticeDevice(candidate: string) {
  if (!enrollmentPublicKey.test(candidate)) throw new Error('Paste the public pairing key from the new device.');
  const connection = await practiceConnection(undefined, pairedScope);
  const {owner, audience, headers, url} = connection;
  const {identity, challenge} = await requestDeviceChallenge(owner, audience, headers, url, '');
  const message = enrollmentMessage(owner, audience, challenge, identity.publicKeyHex, candidate);
  const signed = await archive.practiceDeviceProof(owner, '', message);
  if (signed.publicKeyHex !== identity.publicKeyHex) throw new Error('Device key changed. Start pairing again.');
  await rehearsalSession(owner, pairedScope);
  return JSON.stringify({challengeId: challenge, approver: {publicKeyHex: signed.publicKeyHex,
    signatureHex: rawPracticeSignature(signed.signatureDer)}});
}

export async function acceptPracticeApproval(approval: string) {
  if (approval.length > 1024) throw new Error('Paste the approval from your trusted device.');
  let invite;
  try { invite = JSON.parse(approval); } catch { throw new Error('Paste the approval from your trusted device.'); }
  if (typeof invite?.challengeId !== 'string' || !uuid.test(invite.challengeId) ||
      typeof invite.approver?.publicKeyHex !== 'string' || !enrollmentPublicKey.test(invite.approver.publicKeyHex) ||
      typeof invite.approver?.signatureHex !== 'string' || !/^[0-9a-f]{128}$/.test(invite.approver.signatureHex)) {
    throw new Error('Paste the complete approval from your trusted device.');
  }
  const {owner, audience, headers, url} = await practiceConnection(undefined, pairedScope);
  const identity = await archive.practiceDeviceProof(owner, '', '');
  const message = enrollmentMessage(owner, audience, invite.challengeId, invite.approver.publicKeyHex, identity.publicKeyHex);
  const signed = await archive.practiceDeviceProof(owner, '', message);
  if (signed.publicKeyHex !== identity.publicKeyHex) throw new Error('Device key changed. Start pairing again.');
  await rehearsalSession(owner, pairedScope);
  const response = await fetch(url + '/functions/v1/journal-cloud-practice-enroll', {
    method: 'POST', headers, body: JSON.stringify({challengeId: invite.challengeId, approver: invite.approver,
      candidate: {publicKeyHex: signed.publicKeyHex, signatureHex: rawPracticeSignature(signed.signatureDer)}}),
  });
  if (!response.ok) throw new Error('Enrollment was not confirmed. Get a fresh approval from the trusted device.');
  const result = await response.json();
  if (result?.status !== 'enrolled' || result.fingerprint !== identity.fingerprint) throw new Error('Unexpected enrollment confirmation.');
  await rehearsalSession(owner, pairedScope);
}

export async function createHostedPracticeVault(vaultId: string) {
  return createAccountVault(vaultId, qaEmail);
}

async function createAccountVault(vaultId: string, email: string) {
  if (!uuid.test(vaultId)) throw new Error('Invalid practice vault ID.');
  const {owner} = await rehearsalSession(undefined, email);
  const {code, wrapped, fingerprint} = JSON.parse(await archive.practiceAccountVaultRecovery(
    owner.replace(/-/g, ''), vaultId.replace(/-/g, ''), '', '', true));
  const wrapper = {vaultId, wrapped, fingerprint};
  if (typeof code !== 'string' || !/^[a-f0-9]{64}$/.test(code) || !validRecoveryWrapper(wrapper)) {
    throw new Error('Could not create a practice vault.');
  }
  await rehearsalSession(owner, email);
  return {owner, wrapper, code: code as string};
}

async function checkHostedPracticeCode(owner: string, wrapper: RecoveryWrapper, input: string) {
  const code = input.replace(/[-\s]/g, '').toLowerCase();
  if (!validRecoveryWrapper(wrapper) || !/^[0-9a-f]{64}$/.test(code)) throw new Error('Check your saved recovery code.');
  const actual = await archive.practiceAccountVaultRecovery(owner.replace(/-/g, ''), wrapper.vaultId.replace(/-/g, ''),
    code, wrapper.wrapped, false);
  if (actual !== wrapper.fingerprint) throw new Error('Practice vault key did not match.');
}

const exchangePracticeWrapper = withDeviceRequest(async (owner: string, saving?: RecoveryWrapper) => {
  const scope = saving ? qaEmail : pairedScope;
  const {audience, headers, url} = await practiceConnection(owner, scope);
  const {identity, challenge} = await requestDeviceChallenge(owner, audience, headers, url, '');
  const action = saving ? 'save' : 'read';
  const parts = ['journal-cloud/vault-recovery/v1', audience, owner, challenge, action];
  // Allowlist the wire fields even when a caller supplies extra local state.
  const wrapper = saving && {vaultId: saving.vaultId, wrapped: saving.wrapped, fingerprint: saving.fingerprint};
  if (wrapper) parts.push(wrapper.vaultId, wrapper.wrapped, wrapper.fingerprint);
  const signed = await archive.practiceDeviceProof(owner, '', JSON.stringify(parts));
  if (signed.publicKeyHex !== identity.publicKeyHex) throw new Error('Device key changed. Retry recovery.');
  await rehearsalSession(owner, scope);
  const response = await fetch(url + '/functions/v1/journal-cloud-practice-recovery', {
    method: 'POST', headers, body: JSON.stringify({action, challengeId: challenge,
      publicKeyHex: signed.publicKeyHex, signatureHex: rawPracticeSignature(signed.signatureDer), wrapper}),
  });
  if (response.status === 404) throw new Error('No practice vault has been saved yet.');
  if (response.status === 409) throw new Error('Another practice vault is already saved for this account.');
  if (!response.ok) throw new Error('The server could not confirm this recovery request.');
  const data = await response.json();
  await rehearsalSession(owner, scope);
  if (wrapper && data?.vaultId === wrapper.vaultId) return wrapper;
  if (!wrapper && validRecoveryWrapper(data?.wrapper)) return data.wrapper as RecoveryWrapper;
  throw new Error('Unexpected practice vault response.');
});

export function readPairedPracticeVault(owner: string) {
  return exchangePracticeWrapper(owner);
}

export async function confirmPairedPracticeOwner(owner: string) {
  await rehearsalSession(owner, pairedScope);
}

export async function downloadPairedPracticeFile(owner: string, snapshotId: string) {
  if (!uuid.test(snapshotId)) throw new Error('Choose a specific backup from history.');
  await rehearsalSession(owner, pairedScope);
  const result = await readPracticePhotoArchive(snapshotId, pairedScope);
  if (result.owner !== owner) throw new Error('The signed-in practice account changed.');
  return result.ciphertext;
}

export async function saveHostedPracticeVault(owner: string, wrapper: RecoveryWrapper, code: string) {
  await rehearsalSession(owner);
  await checkHostedPracticeCode(owner, wrapper, code);
  await exchangePracticeWrapper(owner, wrapper);
}

function normalizeVaultCode(input: string) {
  const code = input.replace(/[-\s]/g, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(code)) throw new Error('Enter your saved vault recovery code.');
  return code;
}

export function resumeFirstPhonePracticeUpload() {
  return uploadQueuedPractice(undefined, true, firstDeviceQA);
}

export async function uploadVaultPracticePhoto(snapshotId: string, input: string, firstPhone = false) {
  if (!uuid.test(snapshotId)) throw new Error('Invalid practice snapshot ID.');
  const code = normalizeVaultCode(input);
  const email = firstPhone ? firstDeviceQA : qaEmail;
  const {owner} = await rehearsalSession(undefined, email);
  const wrapper = firstPhone ? (await readFirstDeviceRecord(owner))?.wrapper : await exchangePracticeWrapper(owner);
  if (!wrapper) throw new Error('The first phone is missing its saved vault details.');
  const prepared = JSON.parse(await archive.practiceVaultSnapshot(owner.replace(/-/g, ''), wrapper.vaultId.replace(/-/g, ''),
    code, wrapper.wrapped, snapshotId.replace(/-/g, ''), '', true));
  const bytes = await uploadQueuedPractice({owner, snapshotId, ciphertext: prepared.ciphertext}, true, email);
  return {snapshotId, bytes};
}

export async function recoverVaultPracticePhoto(snapshotId: string, input: string, firstPhone = false) {
  if (snapshotId !== 'latest' && !uuid.test(snapshotId)) throw new Error('Invalid practice snapshot ID.');
  const code = normalizeVaultCode(input);
  if (firstPhone && !uuid.test(snapshotId)) throw new Error('Choose a backup to restore.');
  const email = firstPhone ? firstDeviceQA : qaEmail;
  const {owner, ciphertext, returnedId} = await readPracticePhotoArchive(snapshotId, email);
  const wrapper = firstPhone ? (await readFirstDeviceRecord(owner))?.wrapper : await exchangePracticeWrapper(owner);
  if (!wrapper) throw new Error('The first phone is missing its saved vault details.');
  return verifyRestoredPracticeBackup(owner, returnedId, () => archive.practiceVaultSnapshot(
    owner.replace(/-/g, ''), wrapper.vaultId.replace(/-/g, ''), code, wrapper.wrapped,
    returnedId.replace(/-/g, ''), ciphertext, false), email);
}

export async function recoverHostedPracticeVault(code: string) {
  const {owner} = await rehearsalSession();
  const wrapper = await exchangePracticeWrapper(owner);
  await checkHostedPracticeCode(owner, wrapper, code);
  await rehearsalSession(owner);
  return wrapper.vaultId;
}

// The replacement installation needs its own signed-in QA session and the
// saved recovery code. The network payload contains public keys and signatures.
export async function recoverPracticeVaultAfterDeviceLoss(input: string) {
  const code = input.replace(/[-\s]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(code)) throw new Error('Check your saved recovery code.');
  const {owner, audience, headers, url} = await practiceConnection();
  const {publicKeyHex} = await archive.practiceDeviceProof(owner, '', '');
  async function exchange(body: Record<string, string>) {
    await rehearsalSession(owner);
    const response = await fetch(url + '/functions/v1/journal-cloud-practice-replacement', {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    if (body.action === 'challenge' && response.status === 403) return {alreadyEnrolledCheck: true};
    if (!response.ok) throw new Error('The server could not approve this practice device.');
    return response.json();
  }
  const pending = await exchange({action: 'challenge', publicKeyHex});
  if (pending?.alreadyEnrolledCheck === true) {
    // A previous enrollment may have committed before the response arrived.
    // The ordinary read still requires the server to recognize this device.
    const wrapper = await exchangePracticeWrapper(owner);
    await checkHostedPracticeCode(owner, wrapper, code);
    await rehearsalSession(owner);
    return wrapper.vaultId;
  }
  const {challengeId, vaultId} = pending;
  if (typeof challengeId !== 'string' || !uuid.test(challengeId) || typeof vaultId !== 'string' || !uuid.test(vaultId))
    throw new Error('Invalid practice challenge.');
  const message = JSON.stringify(['journal-cloud/lost-device/v1', audience, owner, challengeId, vaultId, publicKeyHex]);
  const ownerHex = owner.replace(/-/g, ''), vaultHex = vaultId.replace(/-/g, '');
  const verifierHex = await archive.practiceRecoveryVerifier(ownerHex, vaultHex, code);
  const recoverySignatureHex = await archive.practiceRecoverySignature(ownerHex, vaultHex, code, message);
  const device = await archive.practiceDeviceProof(owner, '', message);
  if (device.publicKeyHex !== publicKeyHex) throw new Error('Device key changed. Retry recovery.');
  const result = await exchange({action: 'enroll', challengeId, vaultId, verifierHex, recoverySignatureHex,
    publicKeyHex, signatureHex: rawPracticeSignature(device.signatureDer)});
  if (result?.enrolled !== true) throw new Error('Device enrollment could not be confirmed.');
  const wrapper = await exchangePracticeWrapper(owner);
  if (wrapper.vaultId !== vaultId) throw new Error('Unexpected recovered vault.');
  await checkHostedPracticeCode(owner, wrapper, code);
  await rehearsalSession(owner);
  return vaultId;
}

export async function startFirstDeviceSetup(vaultId: string) {
  const {owner} = await rehearsalSession(undefined, firstSetupScope);
  const pending = await readFirstDeviceRecord(owner);
  if (pending) return {owner, wrapper: pending.wrapper, code: ''};
  return createAccountVault(vaultId, firstSetupScope);
}

export async function finishFirstDeviceSetup(owner: string, wrapper: RecoveryWrapper, input: string) {
  const {audience, url} = await practiceConnection(owner, firstSetupScope);
  const code = normalizeVaultCode(input);
  await checkHostedPracticeCode(owner, wrapper, code);
  const safeWrapper = {vaultId: wrapper.vaultId, wrapped: wrapper.wrapped, fingerprint: wrapper.fingerprint};
  const pending = await readFirstDeviceRecord(owner);
  if (pending && (pending.wrapper.vaultId !== wrapper.vaultId || pending.wrapper.wrapped !== wrapper.wrapped
    || pending.wrapper.fingerprint !== wrapper.fingerprint)) throw new Error('Reopen the saved first-device setup.');

  async function exchange(body: object) {
    const {headers} = await practiceConnection(owner, firstSetupScope);
    return fetch(url + '/functions/v1/journal-cloud-first-device', {method: 'POST', headers, body: JSON.stringify(body)});
  }
  const {publicKeyHex} = await archive.practiceDeviceProof(owner, '', '');
  const ownerHex = owner.replace(/-/g, ''), vaultHex = wrapper.vaultId.replace(/-/g, '');
  const verifierHex = await archive.practiceRecoveryVerifier(ownerHex, vaultHex, code);
  const material = JSON.stringify([publicKeyHex, wrapper.wrapped, wrapper.fingerprint, verifierHex]);
  const encoded = fromByteArray(Uint8Array.from(material, c => c.charCodeAt(0)));
  const {digest} = await archive.practiceDeviceProof(owner, encoded, '');
  async function confirm(challengeId: string) {
    const message = JSON.stringify(['journal-cloud/first-device/v1', audience, owner, challengeId, wrapper.vaultId, digest]);
    const recoverySignatureHex = await archive.practiceRecoverySignature(ownerHex, vaultHex, code, message);
    const device = await archive.practiceDeviceProof(owner, '', message);
    if (device.publicKeyHex !== publicKeyHex) throw new Error('Device key changed during registration.');
    return exchange({action: 'confirm', publicKeyHex, challengeId, wrapper: safeWrapper, verifierHex,
      signatureHex: rawPracticeSignature(device.signatureDer), recoverySignatureHex});
  }
  let result = pending ? await confirm(pending.challengeId) : null;
  if (!result || result.status === 403) {
    const begin = await exchange({action: 'challenge', publicKeyHex});
    if (!begin.ok) throw new Error('First-device setup requires an eligible account with an empty vault.');
    const {challengeId} = await begin.json();
    if (typeof challengeId !== 'string' || !uuid.test(challengeId)) throw new Error('Unexpected first-device challenge.');
    await AsyncStorage.setItem(firstDeviceRecord(owner), JSON.stringify({wrapper: safeWrapper, challengeId}));
    result = await confirm(challengeId);
  }
  if (!result.ok || (await result.json())?.vaultId !== wrapper.vaultId) throw new Error('First-device registration was not confirmed. Retry with your saved code.');
  await rehearsalSession(owner, firstSetupScope);
  return wrapper.vaultId;
}
