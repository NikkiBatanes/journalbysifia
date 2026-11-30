import AsyncStorage from '@react-native-async-storage/async-storage';
import {TurboModuleRegistry} from 'react-native';
import type {Spec} from '../native/NativeJournalArchiveCrypto';

export const localBackupAvailable = __DEV__ || !!TurboModuleRegistry.get<Spec>('JournalArchiveCrypto')?.isLocalBackupEnabled?.();
export const lastExportKey = 'journal:device:last-local-export-at';
export const weeklyReminderKey = 'journal:device:weekly-local-backup-reminder-since';
const week = 7 * 24 * 60 * 60 * 1000;

export async function localBackupReminderDueAt(): Promise<number | null> {
  const enabled = await AsyncStorage.getItem(weeklyReminderKey);
  const enabledAt = Date.parse(enabled ?? '');
  if (!Number.isFinite(enabledAt)) return null;
  const savedAt = Date.parse(await AsyncStorage.getItem(lastExportKey) ?? '');
  return Math.max(enabledAt, Number.isFinite(savedAt) ? savedAt : enabledAt) + week;
}
