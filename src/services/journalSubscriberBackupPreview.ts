import {subscriberDeviceRequests} from './journalSubscriberDeviceRequests';
import {subscriberBackupLimit} from '../../supabase/functions/_shared/journalSubscriberTransferPart';
import {fromByteArray} from 'base64-js';
import {ENV} from '../config/environment';
import {rawDeviceSignature} from './journalDeviceSignature';
import {journalUuid} from './journalRecoveryWrapper';
import type {SubscriberBackup} from './journalSubscriberBackupHistory';
import {subscriberConnection} from './journalSubscriberConnection';
import {enrolledSubscriberWrapper} from './journalSubscriberEnrollment';
import {TIMEOUT_CONFIGS, withAbortableTimeout} from '../utils/apiTimeout';

type Archive = typeof import('../native/NativeJournalArchiveCrypto').default;
type Binding = readonly [string, string, string, string, string, string];

type SnapshotTools = typeof import('../dev/prepareJournalPhotoManifest');
type RestoreComparison = Awaited<ReturnType<SnapshotTools['compareLocalSnapshotResult']>>;

function withRestoreComparison<T>(owner: string, backup: SubscriberBackup, input: string, stillSelected: () => boolean,
  read: (contents: ReturnType<SnapshotTools['inspectLocalSnapshotResult']>, compare: () => Promise<RestoreComparison>,
    checkOwner: () => Promise<void>) => Promise<T>) {
  return subscriberDeviceRequests.runExclusive(() => withSubscriberDownload(owner, backup, input, async (archive, binding, currentToken) => {
    const checkOwner = async () => {
      await currentToken();
      if (!stillSelected()) throw new Error('Backup selection closed');
    };
    await checkOwner();
    const {inspectLocalSnapshotResult, compareLocalSnapshotResult, mediaRestoreToken}: SnapshotTools = require('../dev/prepareJournalPhotoManifest');
    const document = await archive.prepareVaultSnapshotImport(...binding);
    const token = mediaRestoreToken(document);
    try {
      const contents = inspectLocalSnapshotResult(document, backup.snapshotId);
      await checkOwner();
      const compare = () => compareLocalSnapshotResult(document, (uri, remaining) => archive.describeLocalPickerPhoto(uri, remaining),
        false, 'journal', {owner, checkOwner});
      return await read(contents, compare, checkOwner);
    } finally {
      if (token) await archive.readLocalRestoreFrame(token, true);
    }
  }));
}

export function previewSubscriberBackup(owner: string, backup: SubscriberBackup, input: string, stillSelected = () => true) {
  return withRestoreComparison(owner, backup, input, stillSelected, async (contents, compare, checkOwner) => {
    const {records, photos, recordings, unavailableAttachments, sessionNote, entrySections, fileOnlySections} = contents;
    let recovery;
    if (entrySections.length) {
      // A failed device comparison still allows inspection and the separate-note recovery path.
      try {
        const plan = await compare();
        recovery = {...(plan.recoveredSessionNotes ? {recoveredSessionNotes: plan.recoveredSessionNotes} : {}), keys: plan.additionKeys, ready: plan.count, matching: plan.groups.matching.length,
          conflicts: plan.groups.review.length, held: plan.held, deletions: plan.groups.backupOnlyDeletions.length};
      } catch { /* A new preview can retry the comparison. */ }
    }
    await checkOwner();
    return {records, photos, recordings, unavailableAttachments, sessionNote, entrySections, fileOnlySections, recovery};
  });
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

export function addMissingSubscriberEntries(owner: string, backup: SubscriberBackup, input: string,
  reviewedKeys: readonly string[], stillSelected: () => boolean) {
  return withRestoreComparison(owner, backup, input, stillSelected, async (_contents, compare, checkOwner) => {
    const plan = await compare();
    await checkOwner();
    if (plan.additionKeys.length !== reviewedKeys.length || !plan.additionKeys.every((key, i) => key === reviewedKeys[i])) {
      throw new Error('Reopen the preview to review changes on this device');
    }
    if (plan.count > 0) await plan.confirm(checkOwner);
    return {added: plan.count, held: plan.held, conflicts: plan.groups.review.length};
  });
}

async function withSubscriberDownload<T>(owner: string, backup: SubscriberBackup, input: string,
  read: (archive: Archive, binding: Binding, currentToken: () => Promise<string>) => Promise<T>) {
  const code = input.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(code) || !journalUuid.test(backup.snapshotId) ||
      !Number.isSafeInteger(backup.bytes) || backup.bytes < 1 || backup.bytes > subscriberBackupLimit) {
    throw new Error('Invalid recovery code or backup');
  }
  const route = 'journal-cloud-subscriber-history';
  const {currentToken, request, audience, endpoint} = subscriberConnection(owner, route);
  await currentToken();
  const archive: typeof import('../native/NativeJournalArchiveCrypto').default =
    require('../native/NativeJournalArchiveCrypto').default;
  const {publicKeyHex} = await archive.subscriberHistoryProof(owner, audience, '');
  const wrapper = await enrolledSubscriberWrapper(owner, audience, publicKeyHex);
  const {challengeId} = await request({action: 'begin', publicKeyHex});
  if (typeof challengeId !== 'string' || !journalUuid.test(challengeId)) throw new Error('Invalid download challenge');
  const proof = await archive.subscriberDownloadProof(owner, audience, challengeId, backup.snapshotId);
  if (proof.publicKeyHex !== publicKeyHex) throw new Error('Device key changed');
  const token = await currentToken();
  const bytes = await withAbortableTimeout(async signal => {
    const response = await fetch(endpoint, {
      method: 'POST', signal,
      headers: {Authorization: 'Bearer ' + token, apikey: ENV.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json', Accept: 'application/octet-stream'},
      body: JSON.stringify({action: 'download', publicKeyHex, signatureHex: rawDeviceSignature(proof.signatureDer),
        challengeId, snapshotId: backup.snapshotId}),
    });
    if (!response.ok || response.headers.get('X-Journal-Snapshot-Id') !== backup.snapshotId ||
        response.headers.get('Content-Type')?.split(';')[0] !== 'application/octet-stream') {
      throw new Error('Selected backup is unavailable');
    }
    return new Uint8Array(await response.arrayBuffer());
  }, TIMEOUT_CONFIGS.JOURNAL_BACKUP_TRANSFER);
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
