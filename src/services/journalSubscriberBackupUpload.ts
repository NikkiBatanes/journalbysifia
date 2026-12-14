import {DeviceEventEmitter} from 'react-native';
import {subscriberBackupLimit as maxBytes, subscriberNetworkPartBytes, subscriberTransferPart} from '../../supabase/functions/_shared/journalSubscriberTransferPart';
import {fromByteArray, toByteArray} from 'base64-js';
import {ENV} from '../config/environment';
import {rawDeviceSignature} from './journalDeviceSignature';
import {journalUuid} from './journalRecoveryWrapper';
import type {Note, StagedJournalSnapshot, SubscriberJournal} from './journalSavedSessionNoteSnapshot';
import {currentAutomaticState, localUploadContext, withQueue} from './journalSubscriberBackupContext';
import {subscriberDeviceRequests} from './journalSubscriberDeviceRequests';
import {subscriberPartBytes, subscriberSingleUploadLimit} from './journalSubscriberUploadQueue';
import {TIMEOUT_CONFIGS, withAbortableTimeout} from '../utils/apiTimeout';

export type SubscriberUploadSelection = {note: Note; code: string} | {journal: SubscriberJournal; code: string};

type TransferResponse = {snapshotId?: string; status?: string; offset?: number; verifiedBytes?: number};
type UploadStatus = 'queued' | 'stored' | 'empty' | 'too_large' | 'quota_full';

export async function countPendingSubscriberBackups(owner: string) {
  const {currentToken, scope} = await localUploadContext(owner);
  const count = await withQueue(queue => queue.count(scope));
  await currentToken();
  return count;
}

export async function pendingSubscriberQuotaBlocked(owner: string) {
  const {currentToken, scope} = await localUploadContext(owner);
  const blocked = await withQueue(queue => queue.hasQuotaBlock(scope));
  await currentToken();
  return blocked;
}

class SubscriberQuotaFull extends Error {}
class SubscriberVersionRemoved extends Error {}

export function uploadSubscriberBackup(owner: string, selection?: SubscriberUploadSelection,
  background?: {consent: string; signal: AbortSignal}): Promise<UploadStatus> {
  return subscriberDeviceRequests.runExclusive(async () => {
    function checkRun() {
      if (background?.signal.aborted) throw new Error('Background backup paused');
    }
    checkRun();
    const {audience, currentToken, request, endpoint, archive, publicKeyHex, wrapper, scope} = await localUploadContext(owner);
    if (selection) {
      const {withSavedSessionNote, withSubscriberJournal}: typeof import('./journalSavedSessionNoteSnapshot') = require('./journalSavedSessionNoteSnapshot');
      const enqueue = async ({leaf, snapshotId, containerBytes}: StagedJournalSnapshot) => {
        if (containerBytes > maxBytes) return false;
        await withQueue(async queue => {
          await currentToken();
          if (!Number.isSafeInteger(containerBytes) || containerBytes < 1) throw new Error('Invalid backup size');
          if (containerBytes <= subscriberPartBytes) {
            const ciphertext = await archive.encodeSubscriberVaultFile(leaf);
            if (toByteArray(ciphertext).length !== containerBytes) throw new Error('Incomplete pending backup');
            await currentToken();
            await queue.save(scope, snapshotId, ciphertext);
          } else {
            await queue.saveParts(scope, snapshotId, containerBytes, async offset => {
              const part = await archive.encodeSubscriberVaultPart(leaf, offset, containerBytes);
              await currentToken();
              return part;
            });
          }
        });
        DeviceEventEmitter.emit('journalSubscriberBackupQueued', owner);
        return true;
      };
      const queued = 'journal' in selection
        ? await withSubscriberJournal(owner, selection.journal, selection.code, wrapper, maxBytes, enqueue)
        : await withSavedSessionNote(owner, selection.note, selection.code, wrapper, enqueue);
      if (!queued) return 'too_large';
    }
    let pending = await withQueue(queue => queue.read(scope, background?.consent));
    if (!pending) return 'empty';
    let stored = false;
    do {
      const confirmedId = pending.snapshotId;
      let removed = false;
      try {
        const transferred = await send(pending.snapshotId, pending.ciphertext, pending.consent);
        if (transferred === false) {
          pending = await withQueue(queue => queue.read(scope, background?.consent));
          if (!pending) return 'empty';
          continue;
        }
      } catch (error) {
        if (error instanceof SubscriberQuotaFull) {
          await withQueue(queue => queue.markQuotaBlocked(scope, confirmedId));
          DeviceEventEmitter.emit('journalSubscriberQuotaBlocked', owner);
          return 'quota_full';
        }
        if (error instanceof SubscriberVersionRemoved) removed = true;
        else if (selection) return 'queued';
        else throw error;
      }
      pending = await withQueue(async queue => {
        await queue.remove(scope, confirmedId);
        DeviceEventEmitter.emit(removed ? 'journalSubscriberBackupQueueChanged' : 'journalSubscriberBackupStored', owner);
        return queue.read(scope, background?.consent);
      });
      if (!removed) stored = true;
    } while (pending);
    return stored ? 'stored' : 'empty';

    async function send(snapshotId: string, ciphertext: string, consent?: string) {
      if (!journalUuid.test(snapshotId) || !ciphertext.length || ciphertext.length > 4 * Math.ceil(maxBytes / 3)) {
        throw new Error('Invalid pending backup');
      }
      const bytes = toByteArray(ciphertext);
      if (!bytes.length || bytes.length > maxBytes || !(bytes.buffer instanceof ArrayBuffer)) throw new Error('Invalid backup size');
      const body = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
      const resumable = bytes.length > subscriberSingleUploadLimit;
      let offset: number | null = null;
      let fullDigest = '';
      for (;;) {
        checkRun();
        const {challengeId} = await request({action: 'begin', publicKeyHex}, background?.signal);
        if (typeof challengeId !== 'string' || !journalUuid.test(challengeId)) throw new Error('Invalid upload challenge');
        const start: number | null = offset;
        const part = start === null ? body : body.subarray(start, start + subscriberNetworkPartBytes);
        const signingInput = start === null ? ciphertext : fromByteArray(subscriberTransferPart(bytes.length, fullDigest, start, part));
        const signed = await archive.subscriberUploadProof(owner, audience, challengeId, snapshotId, signingInput);
        if (signed.publicKeyHex !== publicKeyHex || !/^[0-9a-f]{64}$/.test(signed.digest)) throw new Error('Invalid device proof');
        if (start === null) fullDigest = signed.digest;
        const envelope = JSON.stringify({publicKeyHex, challengeId, snapshotId, signatureHex: rawDeviceSignature(signed.signatureDer),
          ciphertextBytes: bytes.length, manifestSha256: fullDigest});
        const token = await currentToken();
        if (consent) {
          const setting = await withQueue(queue => currentAutomaticState(queue, scope, token));
          if (!setting || setting.consent !== consent || setting.pending !== snapshotId) return false;
        }
        checkRun();
        const statusOnly: boolean = resumable && start === null;
        const confirmation: TransferResponse = await withAbortableTimeout(async (signal): Promise<TransferResponse> => {
          const response = await fetch(endpoint, {
            method: 'POST', headers: {Authorization: 'Bearer ' + token, apikey: ENV.SUPABASE_ANON_KEY,
              'Content-Type': statusOnly ? 'application/json' : 'application/octet-stream',
              ...(resumable ? {'X-Journal-Transfer': 'resumable'} : {}),
              ...(start === null ? {} : {'X-Journal-Offset': String(start)}),
              ...(statusOnly ? {} : {'X-Journal-Proof': envelope})},
            body: statusOnly ? envelope : part, signal,
          });
          if (response.status === 507 || response.status === 410) {
            const reason = await response.json();
            if (response.status === 507 && reason?.code === 'quota_full') throw new SubscriberQuotaFull();
            if (response.status === 410 && reason?.code === 'version_removed' && reason.snapshotId === snapshotId)
              throw new SubscriberVersionRemoved();
          }
          if (!response.ok) throw new Error('Upload unconfirmed');
          return response.json();
        }, TIMEOUT_CONFIGS.JOURNAL_BACKUP_TRANSFER, background?.signal);
        if (confirmation?.snapshotId !== snapshotId) throw new Error('Backup confirmation does not match');
        if (confirmation.status === 'stored' && confirmation.verifiedBytes === bytes.length) break;
        const next: number | undefined = confirmation.offset;
        if (!resumable || confirmation.status !== 'uploading' || typeof next !== 'number' || !Number.isSafeInteger(next) ||
            next < 0 || next >= bytes.length || (start !== null && next <= start)) {
          throw new Error('Backup confirmation does not match');
        }
        offset = next;
      }
      await currentToken();
    }
  });
}
