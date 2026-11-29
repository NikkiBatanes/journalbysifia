import {ENV} from '../config/environment';
import {rawDeviceSignature} from './journalDeviceSignature';
import {supabase} from './supabaseClient';

export type SubscriberBackup = {snapshotId: string; createdAt: string; bytes: number};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export async function listSubscriberBackups(owner: string): Promise<SubscriberBackup[]> {
  const audience = /^https:\/\/([a-z0-9-]{1,100})\.supabase\.co\/?$/.exec(ENV.SUPABASE_URL)?.[1];
  if (!audience || !uuid.test(owner)) throw new Error('Backup history unavailable');

  async function currentToken() {
    const {data: {session}, error} = await supabase.auth.getSession();
    if (error || session?.user.id !== owner || !session.access_token) throw new Error('Journal account changed');
    return session.access_token;
  }
  async function request(body: Record<string, string>) {
    const token = await currentToken();
    const {data, error} = await supabase.functions.invoke('journal-cloud-subscriber-history', {
      body, headers: {Authorization: 'Bearer ' + token},
    });
    if (error) throw error;
    return data;
  }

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
