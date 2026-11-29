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
          if (watching && reachable && enrolled) await uploadSubscriberBackup(owner);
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
  return () => {
    watching = false;
    unsubscribe();
  };
}
