import {fromByteArray} from 'base64-js';
import {preparePractice, uploadPractice, recoverPractice} from '../journalCloudPracticeStorage';
import {supabase} from '../../services/supabaseClient';
import archive from '../../native/NativeJournalArchiveCrypto';
import {restoreTransferredFixture} from '../journalArchiveTransferProbe';

jest.mock('../../services/supabaseClient', () => ({
  supabase: {auth: {getUser: jest.fn()}, storage: {from: jest.fn()}},
}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({cloudPracticeSnapshot: jest.fn()}));
jest.mock('../journalArchiveTransferProbe', () => ({restoreTransferredFixture: jest.fn()}));

const owner = 'account-a';
const encoded = fromByteArray(new Uint8Array([3, 8, 4]));
const sample = {entry: 'fixture', ciphertext: encoded, owner};
const upload = jest.fn();
const download = jest.fn();
const reader = global.FileReader;

beforeAll(() => {
  Object.defineProperty(global, 'FileReader', {configurable: true, writable: true, value: class {
    result = '';
    onload = () => {};
    readAsDataURL(blob: {encoded: string}) {
      this.result = 'data:application/octet-stream;base64,' + blob.encoded;
      this.onload();
    }
  }});
});
afterAll(() => { global.FileReader = reader; });
beforeEach(() => {
  jest.resetAllMocks();
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {id: owner}}});
  (supabase.storage.from as jest.Mock).mockReturnValue({upload, download});
  upload.mockResolvedValue({error: null});
  download.mockResolvedValue({data: {size: 3, encoded}});
});

it('uploads only ciphertext to one immutable owner path and verifies the readback', async () => {
  (archive.cloudPracticeSnapshot as jest.Mock).mockResolvedValue(JSON.stringify(sample));
  const prepared = await preparePractice('private-code');
  await uploadPractice(prepared);
  expect(supabase.storage.from).toHaveBeenCalledWith('journal-cloud-rehearsal');
  expect(upload).toHaveBeenCalledWith(owner + '/entry-v1.bin', new Uint8Array([3, 8, 4]).buffer,
    {contentType: 'application/octet-stream', upsert: false});
  expect(download).toHaveBeenCalledWith(owner + '/entry-v1.bin');
});
it('confirms a retried upload only when the stored bytes match', async () => {
  upload.mockResolvedValue({error: new Error('already exists')});
  await expect(uploadPractice(sample)).resolves.toBeUndefined();
  download.mockResolvedValue({data: {size: 1, encoded: 'AQ=='}});
  await expect(uploadPractice(sample)).rejects.toThrow('different test entry');
});
it('rejects an unconfirmed upload and an account switch', async () => {
  download.mockResolvedValue({error: new Error('network')});
  await expect(uploadPractice(sample)).rejects.toThrow();
  (supabase.auth.getUser as jest.Mock).mockResolvedValue({data: {user: {id: 'account-b'}}});
  await expect(uploadPractice(sample)).rejects.toThrow('Sign back in');
  expect(upload).toHaveBeenCalledTimes(1);
});
it('recovers from downloaded bytes without a local prepared sample', async () => {
  (archive.cloudPracticeSnapshot as jest.Mock).mockResolvedValue('verified document');
  (restoreTransferredFixture as jest.Mock).mockResolvedValue('expected entry');
  await expect(recoverPractice('private-code')).resolves.toBe('expected entry');
  expect(archive.cloudPracticeSnapshot).toHaveBeenCalledWith('private-code', encoded, false);
  expect(restoreTransferredFixture).toHaveBeenCalledWith('verified document');
});
it('rejects signed-out, oversized, and unauthenticated archives before restoring', async () => {
  (supabase.auth.getUser as jest.Mock).mockResolvedValueOnce({data: {user: null}});
  await expect(recoverPractice('code')).rejects.toThrow('Sign in');
  expect(download).not.toHaveBeenCalled();
  download.mockResolvedValueOnce({data: {size: 16385}});
  await expect(recoverPractice('code')).rejects.toThrow('size');
  (archive.cloudPracticeSnapshot as jest.Mock).mockRejectedValueOnce(new Error('invalid archive'));
  await expect(recoverPractice('code')).rejects.toThrow('invalid archive');
  expect(restoreTransferredFixture).not.toHaveBeenCalled();
});
