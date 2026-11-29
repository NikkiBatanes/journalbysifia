import {Platform} from 'react-native';
import {ENV} from '../config/environment';

interface CloudUser {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
}

// Internal store tests have their own checkout and restore flows.
export function journalCloudAccountAccess(user: CloudUser | null | undefined) {
  const expectedEmail = Platform.select({
    ios: 'journal-first-device-qa-26@example.org',
    android: 'journal-first-android-qa-31@example.org',
  });
  const testerId = ENV.JOURNAL_CLOUD_STORE_TEST && expectedEmail &&
    user?.email_confirmed_at && user.email === expectedEmail ? user.id : null;
  const sandboxRestoreOnly = ENV.JOURNAL_CLOUD_STORE_TEST && Platform.OS === 'android' &&
    Boolean(user?.email_confirmed_at) && user?.email === 'journal-recovery-qa-b343a0fd@example.org';
  const restoreId = testerId ?? (user?.email_confirmed_at &&
    (sandboxRestoreOnly || ENV.JOURNAL_CLOUD_PRODUCTION_RESTORE) ? user.id : null);
  const subscriberId = testerId || sandboxRestoreOnly ? null : restoreId;
  return {testerId, sandboxRestoreOnly, restoreId, subscriberId};
}
