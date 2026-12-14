import {NativeModules} from 'react-native';

// Only the random opt-in identifier goes into OS job storage.
export const scheduleKey = (consent: string) => consent.slice(consent.lastIndexOf('.') + 1);

export const backupScheduler = NativeModules.JournalBackupScheduler as {
  schedule(key: string): Promise<boolean>;
  cancel(key: string): void;
  isRunning(run: string): Promise<boolean>;
  finish(run: string, success: boolean): void;
  addListener(eventType: string): void;
  removeListeners(count: number): void;
};

export async function scheduleSubscriberBackup(consent: string) {
  try {
    return await backupScheduler.schedule(scheduleKey(consent));
  } catch {
    // Foreground backup remains available when background refresh is restricted.
    return false;
  }
}
