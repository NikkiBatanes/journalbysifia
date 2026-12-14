import {journalUuid} from './journalRecoveryWrapper';
import {subscriberConnection} from './journalSubscriberConnection';
import {enrolledSubscriberWrapper} from './journalSubscriberEnrollment';
import {openSubscriberUploadQueue} from './journalSubscriberUploadQueue';
import {createJournalMutationCoordinator} from '../storage/journalMutationCoordinator';

// A pending count can be read while a transfer is waiting on the network.
const queueAccess = createJournalMutationCoordinator();
type UploadQueue = Awaited<ReturnType<typeof openSubscriberUploadQueue>>;
export function withQueue<T>(work: (queue: UploadQueue) => Promise<T>) {
  return queueAccess.runExclusive(async () => {
    const queue = await openSubscriberUploadQueue();
    try {
      return await work(queue);
    } finally {
      queue.close();
    }
  });
}

export async function localUploadContext(owner: string) {
  const connection = subscriberConnection(owner, 'journal-cloud-subscriber-upload');
  await connection.currentToken();
  const archive: typeof import('../native/NativeJournalArchiveCrypto').default =
    require('../native/NativeJournalArchiveCrypto').default;
  const {publicKeyHex} = await archive.subscriberHistoryProof(owner, connection.audience, '');
  const wrapper = await enrolledSubscriberWrapper(owner, connection.audience, publicKeyHex);
  const scope = [connection.audience, owner, wrapper.vaultId, publicKeyHex].join('/');
  return {...connection, archive, publicKeyHex, wrapper, scope};
}

export const automaticKeyOptions = (consent: string) => ({service: 'app.journal.sifia.subscriber.automatic.' + consent, cloudSync: false});

// This is a local consent boundary across sign-outs. The server independently
// authenticates every request and checks the subscriber's billing and device.
export function backupSessionId(token: string): string {
  const encoded = token.split('.')[1];
  if (!encoded) throw new Error('Journal sign-in unavailable');
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encoded.length / 4) * 4, '=');
  const id = JSON.parse(atob(padded)).session_id;
  if (typeof id !== 'string' || !journalUuid.test(id)) throw new Error('Journal sign-in unavailable');
  return id;
}

export async function currentAutomaticState(queue: UploadQueue, scope: string, token: string) {
  const state = await queue.automaticState(scope);
  if (!state || state.consent.startsWith(backupSessionId(token) + '.')) return state;
  await queue.disableAutomatic(scope);
  const {backupScheduler, scheduleKey}: typeof import('./journalSubscriberBackgroundSchedule') = require('./journalSubscriberBackgroundSchedule');
  backupScheduler?.cancel(scheduleKey(state.consent));
  const Keychain: typeof import('react-native-keychain') = require('react-native-keychain');
  await Keychain.resetGenericPassword(automaticKeyOptions(state.consent));
  return null;
}
