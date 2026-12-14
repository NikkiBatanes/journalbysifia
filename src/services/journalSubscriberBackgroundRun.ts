import {NativeEventEmitter, Platform} from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import {checkDeviceRestoreAtStartup} from '../storage/journalRestoreStorage';
import {ENV} from '../config/environment';
import {supabase} from './supabaseClient';
import {backupScheduler, scheduleKey} from './journalSubscriberBackgroundSchedule';
import {currentAutomaticState, localUploadContext, withQueue} from './journalSubscriberBackupContext';
import {queueAutomaticSubscriberBackup} from './journalSubscriberAutomaticBackup';
import {uploadSubscriberBackup} from './journalSubscriberBackupUpload';
import {hasConfirmedSubscriberEnrollment} from './journalSubscriberEnrollment';

export async function runSubscriberBackgroundBackup({run, keyId}: {run: string; keyId: string}) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const events = new NativeEventEmitter(Platform.OS === 'ios' ? backupScheduler : undefined);
  const interruption = events.addListener('journalBackgroundBackupStopped', (id: unknown) => { if (id === run) stop(); });
  let unsubscribeNetwork: (() => void) | undefined;
  let success = false;
  try {
    if (!await backupScheduler.isRunning(run)) return;
    if (!ENV.JOURNAL_CLOUD_PRODUCTION_RESTORE && !ENV.JOURNAL_CLOUD_PRODUCTION_PURCHASE) return;
    const network = await NetInfo.fetch();
    if (!network.isConnected || network.isInternetReachable === false) return;
    unsubscribeNetwork = NetInfo.addEventListener(state => {
      if (state.isConnected === false || state.isInternetReachable === false) stop();
    });
    const {data: {session}, error} = await supabase.auth.getSession();
    if (error || controller.signal.aborted) return;
    if (!session?.user.email_confirmed_at || !await hasConfirmedSubscriberEnrollment(session.user.id)) {
      backupScheduler.cancel(keyId);
      return;
    }
    const owner = session.user.id;
    const ctx = await localUploadContext(owner);
    const setting = await withQueue(async queue => currentAutomaticState(queue, ctx.scope, await ctx.currentToken()));
    if (!setting || scheduleKey(setting.consent) !== keyId) {
      backupScheduler.cancel(keyId);
      return;
    }
    const active = () => !controller.signal.aborted;
    const transfer = {consent: setting.consent, signal: controller.signal};
    if (setting.pending && active() && await uploadSubscriberBackup(owner, undefined, transfer) === 'quota_full') {
      success = true; // Wait for the owner to free storage before the next scheduled attempt.
      return;
    }
    if (!active()) return;
    await checkDeviceRestoreAtStartup();
    if (active() && await queueAutomaticSubscriberBackup(owner, active, setting.consent) && active()) {
      await uploadSubscriberBackup(owner, undefined, transfer);
    }
    success = active();
  } catch {
    // Confirmed history and the encrypted queue determine what to retry.
  } finally {
    unsubscribeNetwork?.();
    interruption.remove();
    backupScheduler.finish(run, success);
  }
}
