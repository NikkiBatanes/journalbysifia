import {subscriberDeviceRequests} from './journalSubscriberDeviceRequests';
import {subscriberConnection} from './journalSubscriberConnection';
import {rawDeviceSignature} from './journalDeviceSignature';
import {journalUuid as uuid} from './journalRecoveryWrapper';

export type SubscriberBackup = {snapshotId: string; createdAt: string; bytes: number; removalPending?: boolean};

export function listSubscriberBackups(owner: string, beforeSnapshot?: string) {
  return subscriberDeviceRequests.runExclusive(() => listSubscriberBackupsExclusive(owner, beforeSnapshot));
}

async function listSubscriberBackupsExclusive(owner: string, beforeSnapshot?: string): Promise<SubscriberBackup[]> {
  if (beforeSnapshot !== undefined && !uuid.test(beforeSnapshot)) throw new Error('Invalid backup cursor');
  const {audience, currentToken, request} = subscriberConnection(owner, 'journal-cloud-subscriber-history');
  await currentToken();
  const native: typeof import('../native/NativeJournalArchiveCrypto').default =
    require('../native/NativeJournalArchiveCrypto').default;
  const {publicKeyHex} = await native.subscriberHistoryProof(owner, audience, '');
  const {challengeId} = await request({action: 'begin', publicKeyHex});
  if (typeof challengeId !== 'string' || !uuid.test(challengeId)) throw new Error('Invalid history challenge');
  const proof = await native.subscriberHistoryProof(owner, audience, challengeId);
  if (proof.publicKeyHex !== publicKeyHex) throw new Error('Enrolled device key changed');
  const {versions} = await request({action: 'list', ...(beforeSnapshot ? {beforeSnapshot} : {}), challengeId, publicKeyHex, signatureHex: rawDeviceSignature(proof.signatureDer)});
  await currentToken();
  if (!Array.isArray(versions) || versions.length > 10 || !versions.every(row =>
    typeof row?.snapshotId === 'string' && uuid.test(row.snapshotId) && typeof row.createdAt === 'string' &&
    Number.isFinite(Date.parse(row.createdAt)) && Number.isSafeInteger(row.bytes) && row.bytes > 0)) {
    throw new Error('Invalid backup history');
  }
  if (new Set(versions.map(row => row.snapshotId)).size !== versions.length || versions.some(row => row.snapshotId === beforeSnapshot)) {
    throw new Error('Invalid backup page');
  }
  return versions.map(({snapshotId, createdAt, bytes, removalPending}) => ({snapshotId, createdAt, bytes, ...(removalPending === true ? {removalPending: true} : {})}));
}

export function deleteSubscriberBackup(owner: string, snapshotId: string) {
  return subscriberDeviceRequests.runExclusive(async () => {
    if (!uuid.test(snapshotId)) throw new Error('Invalid backup ID');
    const {audience, currentToken, request} = subscriberConnection(owner, 'journal-cloud-subscriber-history');
    await currentToken();
    const native: typeof import('../native/NativeJournalArchiveCrypto').default =
      require('../native/NativeJournalArchiveCrypto').default;
    const {publicKeyHex} = await native.subscriberHistoryProof(owner, audience, '');
    const {challengeId} = await request({action: 'begin', publicKeyHex});
    if (typeof challengeId !== 'string' || !uuid.test(challengeId)) throw new Error('Invalid removal challenge');
    const proof = await native.subscriberDeleteProof(owner, audience, challengeId, snapshotId);
    if (proof.publicKeyHex !== publicKeyHex) throw new Error('Enrolled device key changed');
    const result = await request({action: 'delete', snapshotId, publicKeyHex, challengeId, signatureHex: rawDeviceSignature(proof.signatureDer)});
    if (result?.status !== 'removed' || result.snapshotId !== snapshotId) throw new Error('Removal unconfirmed');
    await currentToken();
  });
}
