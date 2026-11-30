import AsyncStorage from '@react-native-async-storage/async-storage';
import {v4 as uuidv4} from 'uuid';
import {rawDeviceSignature} from './journalDeviceSignature';
import {journalUuid, validRecoveryWrapper, type RecoveryWrapper} from './journalRecoveryWrapper';
import {subscriberConnection} from './journalSubscriberConnection';

type Record = {wrapper: RecoveryWrapper; challengeId: string; publicKeyHex: string; confirmed: boolean};
type Setup = {record: Record; code: string};
const hex64 = /^[0-9a-f]{64}$/;
const keyPattern = /^04[0-9a-f]{128}$/;
const inFlight = new Set<string>();
function native(): typeof import('../native/NativeJournalArchiveCrypto').default {
  return require('../native/NativeJournalArchiveCrypto').default;
}
const storageKey = (audience: string, owner: string) => 'journal.subscriber.device.v1.' + audience + '.' + owner;

async function readRecord(key: string): Promise<Record | null> {
  const value = await AsyncStorage.getItem(key);
  if (value === null) return null;
  const record = JSON.parse(value);
  if (!validRecoveryWrapper(record?.wrapper) || typeof record.challengeId !== 'string' || !journalUuid.test(record.challengeId) ||
      typeof record.publicKeyHex !== 'string' || !keyPattern.test(record.publicKeyHex) || typeof record.confirmed !== 'boolean') {
    throw new Error('Could not read saved device setup');
  }
  return record;
}

export async function hasConfirmedSubscriberEnrollment(owner: string) {
  const {audience, currentToken} = subscriberConnection(owner, 'journal-cloud-subscriber-device');
  await currentToken();
  const saved = await readRecord(storageKey(audience, owner));
  if (!saved?.confirmed) return false;
  const key = await native().subscriberHistoryProof(owner, audience, '');
  await currentToken();
  return key.publicKeyHex === saved.publicKeyHex;
}

export async function enrolledSubscriberWrapper(owner: string, audience: string, publicKeyHex: string) {
  const record = await readRecord(storageKey(audience, owner));
  if (!record?.confirmed || record.publicKeyHex !== publicKeyHex) throw new Error('This phone needs Journal Cloud setup');
  return record.wrapper;
}

type Connection = ReturnType<typeof subscriberConnection>;
async function challenge(conn: Connection, publicKeyHex: string) {
  const response = await conn.request({action: 'challenge', publicKeyHex});
  if (typeof response?.challengeId !== 'string' || !journalUuid.test(response.challengeId)) throw new Error('Invalid registration challenge');
  return response.challengeId as string;
}

export async function recoverSubscriberEnrollment(owner: string, input: string) {
  const code = input.replace(/[\s-]/g, '').toLowerCase();
  if (!hex64.test(code)) throw new Error('Invalid recovery code');
  const conn = subscriberConnection(owner, 'journal-cloud-subscriber-replacement');
  const key = storageKey(conn.audience, owner);
  if (inFlight.has(key)) throw new Error('Registration is in progress');
  inFlight.add(key);
  try {
    await conn.currentToken();
    const saved = await readRecord(key);
    const {publicKeyHex} = await native().subscriberDeviceProof(owner, conn.audience, '', '', '');
    if (!keyPattern.test(publicKeyHex)) throw new Error('Invalid device key');
    const result = await conn.request({action: 'challenge', publicKeyHex});
    const {challengeId, vaultId} = result ?? {};
    if (typeof challengeId !== 'string' || !journalUuid.test(challengeId) ||
        typeof vaultId !== 'string' || !journalUuid.test(vaultId)) throw new Error('Invalid recovery challenge');
    if (saved?.confirmed && saved.wrapper.vaultId !== vaultId) throw new Error('Saved vault differs');
    const proof = await native().subscriberReplacementProof(owner, conn.audience, challengeId, vaultId, publicKeyHex, code);
    if (proof.publicKeyHex !== publicKeyHex) throw new Error('Device key changed');
    const {verifierHex, recoverySignatureHex} = JSON.parse(proof.recoveryProof);
    const wrapper = await conn.request({action: 'enroll', publicKeyHex, challengeId, vaultId,
      verifierHex, recoverySignatureHex, signatureHex: rawDeviceSignature(proof.signatureDer)});
    if (!validRecoveryWrapper(wrapper) || wrapper.vaultId !== vaultId ||
        (saved?.confirmed && saved.wrapper.fingerprint !== wrapper.fingerprint)) throw new Error('Vault key differs');
    const {wrapped, fingerprint} = wrapper;
    // This native check opens the envelope and compares the decrypted key's fingerprint.
    await native().subscriberRecoveryProof(owner, conn.audience, challengeId, vaultId, publicKeyHex, code, wrapped, fingerprint);
    await conn.currentToken();
    await AsyncStorage.setItem(key, JSON.stringify({wrapper: {vaultId, wrapped, fingerprint}, challengeId, publicKeyHex, confirmed: true}));
  } finally {
    inFlight.delete(key);
  }
}

export async function startSubscriberEnrollment(owner: string): Promise<Setup> {
  const conn = subscriberConnection(owner, 'journal-cloud-subscriber-device');
  await conn.currentToken();
  const key = storageKey(conn.audience, owner);
  const saved = await readRecord(key);
  if (saved) {
    const existing = await native().subscriberHistoryProof(owner, conn.audience, '');
    if (existing.publicKeyHex !== saved.publicKeyHex) throw new Error('Device key changed');
    await conn.currentToken();
    return {record: saved, code: ''};
  }
  const {publicKeyHex} = await native().subscriberDeviceProof(owner, conn.audience, '', '', '');
  if (!keyPattern.test(publicKeyHex)) throw new Error('Invalid device key');
  const challengeId = await challenge(conn, publicKeyHex);
  const vaultId = uuidv4();
  const {code, wrapped, fingerprint} = JSON.parse(await native().createSubscriberVault(owner, vaultId));
  const wrapper = {vaultId, wrapped, fingerprint};
  if (!validRecoveryWrapper(wrapper) || typeof code !== 'string' || !hex64.test(code)) throw new Error('Invalid vault setup');
  await conn.currentToken();
  return {record: {wrapper, publicKeyHex, challengeId, confirmed: false}, code};
}

export async function confirmSubscriberEnrollment(owner: string, record: Record, input: string) {
  const conn = subscriberConnection(owner, 'journal-cloud-subscriber-device');
  const key = storageKey(conn.audience, owner);
  if (inFlight.has(key)) throw new Error('Registration is in progress');
  inFlight.add(key);
  try {
    await conn.currentToken();
    const saved = await readRecord(key);
    const {vaultId, wrapped, fingerprint} = record.wrapper;
    const publicKeyHex = record.publicKeyHex;
    if (saved && (saved.wrapper.vaultId !== vaultId || saved.wrapper.wrapped !== wrapped ||
        saved.wrapper.fingerprint !== fingerprint || saved.publicKeyHex !== publicKeyHex)) throw new Error('Reopen saved setup');
    const code = input.replace(/[\s-]/g, '').toLowerCase();
    if (!hex64.test(code)) throw new Error('Invalid recovery code');

    const confirm = async (challengeId: string) => {
      const {verifierHex, recoverySignatureHex, commitment} = JSON.parse(await native().subscriberRecoveryProof(
        owner, conn.audience, challengeId, vaultId, publicKeyHex, code, wrapped, fingerprint));
      const proof = await native().subscriberDeviceProof(owner, conn.audience, challengeId, vaultId, commitment);
      if (proof.publicKeyHex !== publicKeyHex) throw new Error('Device key changed');
      const params = {action: 'confirm', publicKeyHex, challengeId, wrapper: {vaultId, wrapped, fingerprint},
        verifierHex, recoverySignatureHex, signatureHex: rawDeviceSignature(proof.signatureDer)};
      const pending = {wrapper: params.wrapper, publicKeyHex, challengeId};
      await conn.currentToken();
      // A lost HTTP response can be retried using the same envelope and challenge.
      await AsyncStorage.setItem(key, JSON.stringify({...pending, confirmed: false}));
      const result = await conn.request(params);
      if (result?.vaultId !== vaultId) throw new Error('Registration was not confirmed');
      await AsyncStorage.setItem(key, JSON.stringify({...pending, confirmed: true}));
      await conn.currentToken();
    };

    try {
      await confirm(saved?.challengeId ?? record.challengeId);
    } catch (error) {
      if ((error as {context?: {status?: number}})?.context?.status !== 403) throw error;
      await confirm(await challenge(conn, publicKeyHex));
    }
  } finally { inFlight.delete(key); }
}
