import {listSubscriberBackups} from '../journalSubscriberBackupHistory';

const owner = '550e8400-e29b-41d4-a716-446655440000';
const challengeId = 'ba6659d7-4c71-4789-94f8-238f60aba6fd';
const publicKeyHex = '04' + '01'.repeat(64);
const mockSession = jest.fn();
const mockInvoke = jest.fn();
const mockProof = jest.fn();
jest.mock('../supabaseClient', () => ({supabase: {
  auth: {getSession: () => mockSession()}, functions: {invoke: (...args: unknown[]) => mockInvoke(...args)},
}}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({__esModule: true, default: {
  subscriberHistoryProof: (...args: unknown[]) => mockProof(...args),
}}));
jest.mock('../../config/environment', () => ({ENV: {SUPABASE_URL: 'https://journal-test.supabase.co'}}));

beforeEach(() => {
  jest.resetAllMocks();
  mockSession.mockResolvedValue({data: {session: {access_token: 'fixture', user: {id: owner}}}});
  mockProof.mockResolvedValue({publicKeyHex, signatureDer: '3006020101020102'});
  mockInvoke.mockResolvedValueOnce({data: {challengeId}});
});

it('lists confirmed metadata with a proof for this project, account and challenge', async () => {
  const backup = {snapshotId: owner, createdAt: '2026-11-29T00:00:00Z', bytes: 1024};
  mockInvoke.mockResolvedValueOnce({data: {versions: [{...backup, internal: true}]}});
  await expect(listSubscriberBackups(owner)).resolves.toEqual([backup]);
  expect(mockProof.mock.calls).toEqual([[owner, 'journal-test', ''], [owner, 'journal-test', challengeId]]);
  expect(mockInvoke.mock.calls[1]).toEqual(['journal-cloud-subscriber-history', {
    headers: {Authorization: 'Bearer fixture'}, body: {
      action: 'list', publicKeyHex, challengeId, signatureHex: '1'.padStart(64,'0') + '2'.padStart(64,'0'),
    },
  }]);
});

it('discards results if the account changes during the request', async () => {
  mockInvoke.mockImplementationOnce(() => {
    mockSession.mockResolvedValue({data: {session: null}});
    return Promise.resolve({data: {versions: []}});
  });
  await expect(listSubscriberBackups(owner)).rejects.toThrow('account changed');
});

it('does not turn an invalid server response into an empty history', async () => {
  mockInvoke.mockResolvedValueOnce({data: {versions: [{}]}});
  await expect(listSubscriberBackups(owner)).rejects.toThrow('Invalid backup history');
});
