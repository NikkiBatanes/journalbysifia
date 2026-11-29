import AsyncStorage from '@react-native-async-storage/async-storage';

import {journalUuid as uuid, validRecoveryWrapper, type RecoveryWrapper} from '../services/journalRecoveryWrapper';
export {validRecoveryWrapper, type RecoveryWrapper} from '../services/journalRecoveryWrapper';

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
