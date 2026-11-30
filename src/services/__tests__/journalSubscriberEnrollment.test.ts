import {startSubscriberEnrollment, confirmSubscriberEnrollment, recoverSubscriberEnrollment} from '../journalSubscriberEnrollment';

const owner = '550e8400-e29b-41d4-a716-446655440000';
const challengeId = 'ba6659d7-4c71-4789-94f8-238f60aba6fd';
const vaultId = '9607ffec-d60a-4df2-8426-1567f4f2cc79';
const publicKeyHex = '04' + 'be'.repeat(64);
const code = '42'.repeat(32);
const wrapped = '01' + 'ab'.repeat(72);
const fingerprint = '93'.repeat(32);
const mockStore = new Map<string, string>();
const mockInvoke = jest.fn();
const mockSession = jest.fn();
const mockCreate = jest.fn();
const mockKey = jest.fn();
const mockRecovery = jest.fn();
const mockReplacement = jest.fn();

jest.mock('uuid', () => ({v4: () => '9607ffec-d60a-4df2-8426-1567f4f2cc79'}));
jest.mock('../supabaseClient', () => ({supabase: {
  auth: {getSession: () => mockSession()}, functions: {invoke: (...args: unknown[]) => mockInvoke(...args)},
}}));
jest.mock('../../config/environment', () => ({ENV: {SUPABASE_URL: 'https://journal-test.supabase.co'}}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: async (key: string) => mockStore.get(key) ?? null,
  setItem: async (key: string, value: string) => mockStore.set(key, value),
}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({__esModule: true, default: {
  subscriberDeviceProof: (...args: unknown[]) => mockKey(...args),
  subscriberHistoryProof: (...args: unknown[]) => mockKey(...args),
  subscriberRecoveryProof: (...args: unknown[]) => mockRecovery(...args),
  createSubscriberVault: (...args: unknown[]) => mockCreate(...args),
  subscriberReplacementProof: (...args: unknown[]) => mockReplacement(...args),
}}));

beforeEach(() => {
  mockStore.clear();
  jest.resetAllMocks();
  mockSession.mockResolvedValue({data: {session: {access_token: 'fixture', user: {id: owner}}}});
  mockKey.mockResolvedValue({publicKeyHex, signatureDer: '3006020101020102'});
  mockCreate.mockResolvedValue(JSON.stringify({code, wrapped, fingerprint}));
  mockReplacement.mockResolvedValue({publicKeyHex, signatureDer: '3006020101020102',
    recoveryProof: JSON.stringify({verifierHex: '77'.repeat(32), recoverySignatureHex: '11'.repeat(64)})});
  mockRecovery.mockResolvedValue(JSON.stringify({verifierHex: '77'.repeat(32), recoverySignatureHex: '11'.repeat(64), commitment: '70'.repeat(32)}));
});

it('recovers the original vault after a lost response and keeps the recovery code on the device', async () => {
  mockInvoke.mockResolvedValueOnce({data: {challengeId, vaultId}}).mockRejectedValueOnce(new Error('offline'));
  await expect(recoverSubscriberEnrollment(owner, code)).rejects.toThrow('offline');
  expect(mockStore.size).toBe(0);
  mockInvoke.mockResolvedValueOnce({data: {challengeId, vaultId}}).mockResolvedValueOnce({data: {vaultId, wrapped, fingerprint}});
  await recoverSubscriberEnrollment(owner, code);
  expect(mockRecovery).toHaveBeenCalledWith(owner, 'journal-test', challengeId, vaultId, publicKeyHex, code, wrapped, fingerprint);
  expect(mockInvoke.mock.calls[3][0]).toBe('journal-cloud-subscriber-replacement');
  expect(mockInvoke.mock.calls[3][1].body.action).toBe('enroll');
  expect(JSON.stringify(mockInvoke.mock.calls)).not.toContain(code);
  const stored = [...mockStore.values()][0];
  expect(stored).not.toContain(code);
  expect(JSON.parse(stored)).toEqual({challengeId, publicKeyHex, confirmed: true, wrapper: {vaultId, wrapped, fingerprint}});
  expect(mockCreate).not.toHaveBeenCalled();
});

it('keeps setup incomplete if the server returns another vault or the envelope fails verification', async () => {
  mockInvoke.mockResolvedValueOnce({data: {challengeId, vaultId}}).mockResolvedValueOnce({data: {vaultId: owner, wrapped, fingerprint}});
  await expect(recoverSubscriberEnrollment(owner, code)).rejects.toThrow('Vault key differs');
  mockInvoke.mockResolvedValueOnce({data: {challengeId, vaultId}}).mockResolvedValueOnce({data: {vaultId, wrapped, fingerprint}});
  mockRecovery.mockRejectedValueOnce(new Error('invalid envelope'));
  await expect(recoverSubscriberEnrollment(owner, code)).rejects.toThrow('invalid envelope');
  expect(mockStore.size).toBe(0);
});

it('waits for the server to accept the phone before generating its vault', async () => {
  mockInvoke.mockResolvedValueOnce({error: new Error('Access denied')});
  await expect(startSubscriberEnrollment(owner)).rejects.toThrow('Access denied');
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockStore.size).toBe(0);
});

it('resumes the same vault after a lost acknowledgement without sending or persisting the code', async () => {
  mockInvoke.mockResolvedValueOnce({data: {challengeId}}).mockRejectedValueOnce(new Error('offline'));
  const first = await startSubscriberEnrollment(owner);
  await expect(confirmSubscriberEnrollment(owner, first.record, code)).rejects.toThrow('offline');
  expect(mockStore.size).toBe(1);
  const resumed = await startSubscriberEnrollment(owner);
  expect(resumed).toEqual({...first, code: ''});
  mockInvoke.mockResolvedValueOnce({data: {vaultId}});
  await confirmSubscriberEnrollment(owner, resumed.record, code);
  expect((await startSubscriberEnrollment(owner)).record.confirmed).toBe(true);
  expect(mockInvoke.mock.calls[1]).toEqual(mockInvoke.mock.calls[2]);
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(mockInvoke.mock.calls)).not.toContain(code);
  expect(Array.from(mockStore.values())[0]).not.toContain(code);
  mockKey.mockResolvedValueOnce({publicKeyHex: '04' + 'aa'.repeat(64)});
  await expect(startSubscriberEnrollment(owner)).rejects.toThrow('Device key changed');
});

it('uses a fresh challenge with the original vault if the first challenge expired', async () => {
  const refreshed = 'e19d9d75-4674-4426-95b8-84bf21a461df';
  mockInvoke.mockResolvedValueOnce({data: {challengeId}})
    .mockResolvedValueOnce({error: {context: {status: 403}}})
    .mockResolvedValueOnce({data: {challengeId: refreshed}})
    .mockResolvedValueOnce({data: {vaultId}});
  const setup = await startSubscriberEnrollment(owner);
  await confirmSubscriberEnrollment(owner, setup.record, code);
  expect(mockRecovery.mock.calls.map(args => args[2])).toEqual([challengeId, refreshed]);
  expect(mockInvoke.mock.calls[3][1].body.wrapper).toEqual(setup.record.wrapper);
});

it('rejects an account switch or a recovery code that cannot open the vault', async () => {
  mockInvoke.mockResolvedValueOnce({data: {challengeId}});
  const setup = await startSubscriberEnrollment(owner);
  mockRecovery.mockRejectedValueOnce(new Error('Invalid code'));
  await expect(confirmSubscriberEnrollment(owner, setup.record, '09'.repeat(32))).rejects.toThrow('Invalid code');
  mockSession.mockResolvedValueOnce({data: {session: null}});
  await expect(confirmSubscriberEnrollment(owner, setup.record, code)).rejects.toThrow('account changed');
  expect(mockInvoke).toHaveBeenCalledTimes(1);
  expect(mockStore.size).toBe(0);
});
