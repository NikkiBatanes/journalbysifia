import AsyncStorage from '@react-native-async-storage/async-storage';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type RecoveryWrapper = {vaultId: string; wrapped: string; fingerprint: string};

export function validRecoveryWrapper(value: unknown): value is RecoveryWrapper {
  if (!value || typeof value !== 'object') return false;
  const w = value as Partial<RecoveryWrapper>;
  return typeof w.vaultId === 'string' && uuid.test(w.vaultId)
    && typeof w.wrapped === 'string' && /^01[0-9a-f]{144}$/.test(w.wrapped)
    && typeof w.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(w.fingerprint);
}

// Keep only the encrypted envelope and retry nonce. A confirmed server write
// can then be acknowledged after a process restart using the same saved code.
export const firstDeviceRecord = (owner: string) => 'journal.qa.first-device.v1.' + owner;
export async function readFirstDeviceRecord(owner: string) {
  const stored = await AsyncStorage.getItem(firstDeviceRecord(owner));
  if (stored === null) return null;
  const record = JSON.parse(stored);
  if (!validRecoveryWrapper(record?.wrapper) || typeof record.challengeId !== 'string' || !uuid.test(record.challengeId))
    throw new Error('The saved first-device setup could not be read.');
  return {wrapper: record.wrapper as RecoveryWrapper, challengeId: record.challengeId as string};
}
