import {DeviceEventEmitter} from 'react-native';
import {onLocalJournalWrite} from '../storage/journalMutationCoordinator';
import NetInfo from '@react-native-community/netinfo';
import {hasConfirmedSubscriberEnrollment} from './journalSubscriberEnrollment';
import {uploadSubscriberBackup} from './journalSubscriberBackupUpload';

// The caller subscribes only while this account is signed in and Journal is active.
// NetInfo also delivers the current connection when the listener is installed.
export function watchPendingSubscriberUpload(owner: string) {
  let watching = true;
  let reachable = false;
  let running = false;
  let retryRequested = false;

  async function resume() {
    retryRequested = true;
    if (running) return;
    running = true;
    try {
      while (watching && reachable && retryRequested) {
        retryRequested = false;
        try {
          const enrolled = await hasConfirmedSubscriberEnrollment(owner);
          if (!watching || !reachable || !enrolled) continue;
          if (await uploadSubscriberBackup(owner) === 'quota_full') continue;
          if (!watching || !reachable) continue;
          const {queueAutomaticSubscriberBackup}: typeof import('./journalSubscriberAutomaticBackup') = require('./journalSubscriberAutomaticBackup');
          const queued = await queueAutomaticSubscriberBackup(owner, () => watching && reachable);
          if (watching && reachable && queued) await uploadSubscriberBackup(owner);
        } catch {
          // The queue retains the encrypted version for the next connection or manual retry.
        }
      }
    } finally {
      running = false;
    }
  }

  const unsubscribe = NetInfo.addEventListener(state => {
    const previouslyReachable = reachable;
    reachable = state.isConnected === true && state.isInternetReachable === true;
    if (watching && reachable && !previouslyReachable) void resume();
  });
  const changed = DeviceEventEmitter.addListener('journalSubscriberAutomaticChanged', (account: string) => {
    if (account === owner && reachable) void resume();
  });
  const deleted = DeviceEventEmitter.addListener('journalSubscriberBackupDeleted', (account: string) => {
    if (account === owner && reachable) void resume();
  });
  // Give a burst of edits time to settle before taking the next snapshot.
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const stopWatchingSaves = onLocalJournalWrite(() => {
    if (!reachable) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { if (watching && reachable) void resume(); }, 8000);
  });
  // Also pick up saves from drafts and editors without a shared save event.
  const timer = setInterval(() => { if (reachable) void resume(); }, 15 * 60 * 1000);
  return () => {
    watching = false;
    stopWatchingSaves();
    clearTimeout(saveTimer);
    clearInterval(timer);
    changed.remove();
    deleted.remove();
    unsubscribe();
  };
}
