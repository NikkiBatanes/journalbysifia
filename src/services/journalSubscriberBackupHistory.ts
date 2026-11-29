import {subscriberDeviceRequests} from './journalSubscriberDeviceRequests';
import {subscriberConnection} from './journalSubscriberConnection';
import {rawDeviceSignature} from './journalDeviceSignature';
import {journalUuid as uuid} from './journalRecoveryWrapper';

export type SubscriberBackup = {snapshotId: string; createdAt: string; bytes: number};

export function listSubscriberBackups(owner: string) {
  return subscriberDeviceRequests.runExclusive(() => listSubscriberBackupsExclusive(owner));
}

async function listSubscriberBackupsExclusive(owner: string): Promise<SubscriberBackup[]> {
  const {audience, currentToken, request} = subscriberConnection(owner, 'journal-cloud-subscriber-history');
  await currentToken();
  const native: typeof import('../native/NativeJournalArchiveCrypto').default =
    require('../native/NativeJournalArchiveCrypto').default;
  const {publicKeyHex} = await native.subscriberHistoryProof(owner, audience, '');
  const {challengeId} = await request({action: 'begin', publicKeyHex});
  if (typeof challengeId !== 'string' || !uuid.test(challengeId)) throw new Error('Invalid history challenge');
  const proof = await native.subscriberHistoryProof(owner, audience, challengeId);
  if (proof.publicKeyHex !== publicKeyHex) throw new Error('Enrolled device key changed');
  const {versions} = await request({action: 'list', challengeId, publicKeyHex, signatureHex: rawDeviceSignature(proof.signatureDer)});
  await currentToken();
  if (!Array.isArray(versions) || versions.length > 10 || !versions.every(row =>
    typeof row?.snapshotId === 'string' && uuid.test(row.snapshotId) && typeof row.createdAt === 'string' &&
    Number.isFinite(Date.parse(row.createdAt)) && Number.isSafeInteger(row.bytes) && row.bytes > 0)) {
    throw new Error('Invalid backup history');
  }
  return versions.map(({snapshotId, createdAt, bytes}) => ({snapshotId, createdAt, bytes}));
}
