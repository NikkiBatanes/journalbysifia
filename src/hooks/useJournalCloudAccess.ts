import {useCallback, useRef, useState} from 'react';
import {AppState, DeviceEventEmitter} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {readJournalCloudBackupAccess, readSubscriberStorageUsage} from '../services/journalCloudEntitlementService';

type VerifiedAccess = Awaited<ReturnType<typeof readJournalCloudBackupAccess>>;
type Access = VerifiedAccess | 'checking' | 'unavailable';

export function useJournalCloudAccess(owner: string | null) {
  const [result, setResult] = useState<{owner: string; access: Access} | null>(null);
  const revision = useRef(0);

  const check = useCallback((showLoading: boolean) => {
    if (!owner) return;
    const request = ++revision.current;
    if (showLoading) setResult({owner, access: 'checking'});
    const finish = (access: Access) => {
      if (revision.current === request) setResult({owner, access});
    };
    readJournalCloudBackupAccess(owner).then(finish, () => finish('unavailable'));
  }, [owner]);

  const refresh = useCallback(() => check(true), [check]);

  useFocusEffect(useCallback(() => {
    if (!owner) return;
    let previousState = AppState.currentState;
    refresh();
    const subscription = AppState.addEventListener('change', state => {
      if (state === previousState) return;
      previousState = state;
      // Keep an unfinished phone setup mounted while rechecking the same account.
      if (state === 'active') check(false);
      else revision.current++;
    });
    return () => {
      revision.current++;
      subscription?.remove();
    };
  }, [owner, refresh, check]));

  const acceptRestore = (access: VerifiedAccess) => {
    if (!owner) return;
    revision.current++;
    setResult({owner, access});
  };

  const access: Access = !owner ? 'inactive' : result?.owner === owner ? result.access : 'checking';
  return {access, refresh, acceptRestore};
}

function storageSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let amount = bytes;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit++;
  }
  return `${Number(amount.toFixed(1))} ${units[unit]}`;
}

export function useSubscriberStorageLabel(activeOwner: string | null) {
  const [storage, setStorage] = useState<{owner: string; label: string} | null>(null);
  useFocusEffect(useCallback(() => {
    setStorage(null);
    if (!activeOwner) return;
    let revision = 0;
    async function refresh(owner: string) {
      const request = ++revision;
      try {
        const {allocated, limit} = await readSubscriberStorageUsage(owner);
        if (request === revision) setStorage({owner, label: `${storageSize(allocated)} of ${storageSize(limit)} used, including pending uploads`});
      } catch {
        if (request === revision) setStorage(null);
      }
    }
    const subscription = DeviceEventEmitter.addListener('journalSubscriberBackupStored', (owner: string) => {
      if (owner === activeOwner) void refresh(owner);
    });
    void refresh(activeOwner);
    return () => { revision++; subscription.remove(); };
  }, [activeOwner]));
  return storage && storage.owner === activeOwner ? storage.label : null;
}

export function useJournalCloudAccountRow(owner: string | null) {
  const {access} = useJournalCloudAccess(owner);
  const label = useSubscriberStorageLabel(access === 'active' ? owner : null);
  switch (access) {
    case 'active':
      return {title: 'Journal Cloud Active', subtitle: label ?? 'Manage your cloud backups'};
    case 'recovery_only':
      return {title: 'Recover cloud backups', subtitle: 'Restore backups during your 90-day recovery period'};
    case 'checking':
      return {title: 'Journal Cloud', subtitle: 'Checking your subscription…'};
    case 'unavailable':
      return {title: 'Journal Cloud', subtitle: 'Open to check your subscription again'};
    case 'inactive':
      return {title: 'Get Journal Cloud', subtitle: 'Optional cloud backup, recovery and device sync'};
  }
}
