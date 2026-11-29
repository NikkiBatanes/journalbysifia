import {subscriberDeviceRequests} from './journalSubscriberDeviceRequests';
import {fromByteArray} from 'base64-js';
import {ENV} from '../config/environment';
import {rawDeviceSignature} from './journalDeviceSignature';
import {journalUuid} from './journalRecoveryWrapper';
import type {SubscriberBackup} from './journalSubscriberBackupHistory';
import {subscriberConnection} from './journalSubscriberConnection';
import {enrolledSubscriberWrapper} from './journalSubscriberEnrollment';

type Archive = typeof import('../native/NativeJournalArchiveCrypto').default;
type Binding = readonly [string, string, string, string, string, string];

export function previewSubscriberBackup(owner: string, backup: SubscriberBackup, input: string) {
  return subscriberDeviceRequests.runExclusive(() => withSubscriberDownload(owner, backup, input, async (archive, binding, currentToken) => {
    const document = await archive.previewVaultSnapshot(...binding);
    const {inspectLocalSnapshotResult}: typeof import('../dev/prepareJournalPhotoManifest') = require('../dev/prepareJournalPhotoManifest');
    const {records, photos, sessionNote} = inspectLocalSnapshotResult(document, backup.snapshotId);
    await currentToken();
    return {records, photos, sessionNote};
  }));
}

export function restoreSubscriberNoteCopy(owner: string, backup: SubscriberBackup, input: string, stillSelected: () => boolean) {
  return subscriberDeviceRequests.runExclusive(() => withSubscriberDownload(owner, backup, input, async (archive, binding, currentToken) => {
    const checkOwner = async () => {
      await currentToken();
      if (!stillSelected()) throw new Error('Backup selection closed');
    };
    await checkOwner();
    const {restoreSavedSessionNote}: typeof import('./journalSavedSessionNoteRestore') = require('./journalSavedSessionNoteRestore');
    const document = await archive.prepareVaultSnapshotImport(...binding);
    return restoreSavedSessionNote(document, backup.snapshotId, 'copy', checkOwner);
  }));
}

async function withSubscriberDownload<T>(owner: string, backup: SubscriberBackup, input: string,
  read: (archive: Archive, binding: Binding, currentToken: () => Promise<string>) => Promise<T>) {
  const code = input.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(code) || !journalUuid.test(backup.snapshotId) ||
      !Number.isSafeInteger(backup.bytes) || backup.bytes < 1 || backup.bytes > 2 * 1024 * 1024) {
    throw new Error('Invalid recovery code or backup');
  }
  const route = 'journal-cloud-subscriber-history';
  const {currentToken, request, audience} = subscriberConnection(owner, route);
  await currentToken();
  const archive: typeof import('../native/NativeJournalArchiveCrypto').default =
    require('../native/NativeJournalArchiveCrypto').default;
  const {publicKeyHex} = await archive.subscriberHistoryProof(owner, audience, '');
  const wrapper = await enrolledSubscriberWrapper(owner, audience, publicKeyHex);
  const {challengeId} = await request({action: 'begin', publicKeyHex});
  if (typeof challengeId !== 'string' || !journalUuid.test(challengeId)) throw new Error('Invalid download challenge');
  const proof = await archive.subscriberDownloadProof(owner, audience, challengeId, backup.snapshotId);
  if (proof.publicKeyHex !== publicKeyHex) throw new Error('Device key changed');
  const response = await fetch('https://' + audience + '.supabase.co/functions/v1/' + route, {
    method: 'POST',
    headers: {Authorization: 'Bearer ' + await currentToken(), apikey: ENV.SUPABASE_ANON_KEY,
      'Content-Type': 'application/json', Accept: 'application/octet-stream'},
    body: JSON.stringify({action: 'download', publicKeyHex, signatureHex: rawDeviceSignature(proof.signatureDer),
      challengeId, snapshotId: backup.snapshotId}),
  });
  if (!response.ok || response.headers.get('X-Journal-Snapshot-Id') !== backup.snapshotId ||
      response.headers.get('Content-Type')?.split(';')[0] !== 'application/octet-stream') {
    throw new Error('Selected backup is unavailable');
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== backup.bytes) throw new Error('Incomplete download');
  await currentToken();
  const leaf = await archive.stageSubscriberDownload(fromByteArray(bytes));
  try {
    return await read(archive, [owner.replace(/-/g, ''), wrapper.vaultId.replace(/-/g, ''),
      code, wrapper.wrapped, backup.snapshotId.replace(/-/g, ''), leaf], currentToken);
  } finally {
    await archive.discardVaultSnapshot(leaf);
  }
}
