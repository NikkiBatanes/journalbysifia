import {toByteArray} from 'base64-js';
import {supabase} from '../services/supabaseClient';
import archive from '../native/NativeJournalArchiveCrypto';
import {restoreTransferredFixture} from './journalArchiveTransferProbe';

const bucket = 'journal-cloud-rehearsal';
const maxBytes = 16384;
const pathFor = (owner: string) => owner + '/entry-v1.bin';

async function signedInOwner() {
  const {data, error} = await supabase.auth.getUser();
  if (error || !data.user) throw new Error('Sign in with the designated test account.');
  return data.user.id;
}

export async function preparePractice(code: string) {
  const owner = await signedInOwner();
  const {entry, ciphertext}: {entry: string; ciphertext: string} =
    JSON.parse(await archive.cloudPracticeSnapshot(code, '', true));
  return {owner, entry, ciphertext};
}

async function download(owner: string) {
  const {data, error} = await supabase.storage.from(bucket).download(pathFor(owner));
  if (error || !data) throw new Error('The test archive could not be downloaded. Check the account and storage setup.');
  if (data.size === 0 || data.size > maxBytes) throw new Error('Unexpected test archive size.');
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = typeof reader.result === 'string' && /^data:[^,]*;base64,([A-Za-z0-9+/=]+)$/.exec(reader.result);
      if (value) resolve(value[1]);
      else reject(new Error('The test archive could not be read.'));
    };
    reader.onerror = () => reject(new Error('The test archive could not be read.'));
    reader.readAsDataURL(data);
  });
}

export async function uploadPractice(sample: Awaited<ReturnType<typeof preparePractice>>) {
  if (await signedInOwner() !== sample.owner) throw new Error('Sign back in to the account that prepared this entry.');
  const bytes = toByteArray(sample.ciphertext);
  if (!bytes.length || bytes.length > maxBytes) throw new Error('Unexpected test archive size.');
  // An earlier upload may have succeeded even if its response was lost.
  // Only a byte-identical readback counts as success.
  const store = supabase.storage.from(bucket);
  const {error} = await store.upload(pathFor(sample.owner), bytes.buffer as ArrayBuffer,
    {contentType: 'application/octet-stream', upsert: false});
  let saved: string;
  try {
    saved = await download(sample.owner);
  } catch (readError) {
    if (error) throw new Error('Upload unconfirmed. Keep the code and retry with the same entry.');
    throw readError;
  }
  if (saved !== sample.ciphertext) throw new Error('This account already holds a different test entry.');
  if (await signedInOwner() !== sample.owner) throw new Error('Account changed during the test.');
}

export async function recoverPractice(code: string) {
  const owner = await signedInOwner();
  const bytes = await download(owner);
  const verified = await archive.cloudPracticeSnapshot(code, bytes, false);
  if (await signedInOwner() !== owner) throw new Error('Account changed during recovery.');
  return restoreTransferredFixture(verified);
}
