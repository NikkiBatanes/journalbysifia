import {DeviceEventEmitter} from 'react-native';
import {toByteArray} from 'base64-js';
import {ENV} from '../config/environment';
import {rawDeviceSignature} from './journalDeviceSignature';
import {journalUuid} from './journalRecoveryWrapper';
import type {Note} from './journalSavedSessionNoteSnapshot';
import {subscriberConnection} from './journalSubscriberConnection';
import {enrolledSubscriberWrapper} from './journalSubscriberEnrollment';
import {subscriberDeviceRequests} from './journalSubscriberDeviceRequests';
import {openSubscriberUploadQueue} from './journalSubscriberUploadQueue';

const route = 'journal-cloud-subscriber-upload';
const maxBytes = 2 * 1024 * 1024;
type Selection = {note: Note; code: string};

type UploadStatus = 'queued' | 'stored' | 'empty' | 'too_large';

export function uploadSubscriberBackup(owner: string, selection?: Selection): Promise<UploadStatus> {
  return subscriberDeviceRequests.runExclusive(async () => {
    const {audience, currentToken, request} = subscriberConnection(owner, route);
    await currentToken();
    const archive: typeof import('../native/NativeJournalArchiveCrypto').default =
      require('../native/NativeJournalArchiveCrypto').default;
    const {publicKeyHex} = await archive.subscriberHistoryProof(owner, audience, '');
    const wrapper = await enrolledSubscriberWrapper(owner, audience, publicKeyHex);
    const scope = [audience, owner, wrapper.vaultId, publicKeyHex].join('/');
    const queue = await openSubscriberUploadQueue();
    try {
      if (selection) {
        const {withSavedSessionNote}: typeof import('./journalSavedSessionNoteSnapshot') = require('./journalSavedSessionNoteSnapshot');
        const queued = await withSavedSessionNote(owner, selection.note, selection.code, wrapper, async ({leaf, snapshotId, containerBytes}) => {
          if (containerBytes > maxBytes) return null;
          const ciphertext = await archive.encodeSubscriberVaultFile(leaf);
          await currentToken();
          await queue.save(scope, snapshotId, ciphertext);
          return true;
        });
        if (!queued) return 'too_large';
      }
      let pending = await queue.read(scope);
      if (!pending) return 'empty';
      do {
        try {
          await send(pending.snapshotId, pending.ciphertext);
        } catch (error) {
          if (selection) return 'queued';
          throw error;
        }
        await queue.remove(scope, pending.snapshotId);
        DeviceEventEmitter.emit('journalSubscriberBackupStored', owner);
        pending = await queue.read(scope);
      } while (pending);
      return 'stored';
    } finally {
      queue.close();
    }

    async function send(snapshotId: string, ciphertext: string) {
      if (!journalUuid.test(snapshotId) || !ciphertext.length || ciphertext.length > 4 * Math.ceil(maxBytes / 3)) {
        throw new Error('Invalid pending backup');
      }
      const bytes = toByteArray(ciphertext);
      if (!bytes.length || bytes.length > maxBytes) throw new Error('Invalid backup size');
      const {challengeId} = await request({action: 'begin', publicKeyHex});
      if (typeof challengeId !== 'string' || !journalUuid.test(challengeId)) throw new Error('Invalid upload challenge');
      const signed = await archive.subscriberUploadProof(owner, audience, challengeId, snapshotId, ciphertext);
      if (signed.publicKeyHex !== publicKeyHex || !/^[0-9a-f]{64}$/.test(signed.digest)) throw new Error('Invalid device proof');
      const response = await fetch('https://' + audience + '.supabase.co/functions/v1/' + route, {
        method: 'POST', headers: {Authorization: 'Bearer ' + await currentToken(), apikey: ENV.SUPABASE_ANON_KEY,
          'Content-Type': 'application/octet-stream', 'X-Journal-Proof': JSON.stringify({publicKeyHex, challengeId, snapshotId,
            signatureHex: rawDeviceSignature(signed.signatureDer), ciphertextBytes: bytes.length, manifestSha256: signed.digest})},
        body: bytes,
      });
      if (!response.ok) throw new Error('Upload unconfirmed');
      const confirmation = await response.json();
      if (confirmation?.status !== 'stored' || confirmation.snapshotId !== snapshotId || confirmation.verifiedBytes !== bytes.length) {
        throw new Error('Backup confirmation does not match');
      }
      await currentToken();
    }
  });
}
