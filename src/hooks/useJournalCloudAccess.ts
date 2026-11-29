import {useCallback, useEffect, useRef, useState} from 'react';
import {useFocusEffect} from '@react-navigation/native';
import {readJournalCloudBackupAccess, readSubscriberStorageUsage} from '../services/journalCloudEntitlementService';

type VerifiedAccess = Awaited<ReturnType<typeof readJournalCloudBackupAccess>>;
type Access = VerifiedAccess | 'checking' | 'unavailable';

export function useJournalCloudAccess(owner: string | null) {
  const [result, setResult] = useState<{owner: string; access: Access} | null>(null);
  const revision = useRef(0);

  const refresh = useCallback(() => {
    if (!owner) return;
    const request = ++revision.current;
    setResult({owner, access: 'checking'});
    const finish = (access: Access) => {
      if (revision.current === request) setResult({owner, access});
    };
    readJournalCloudBackupAccess(owner).then(finish, () => finish('unavailable'));
  }, [owner]);

  useFocusEffect(useCallback(() => {
    refresh();
    return () => { revision.current++; };
  }, [refresh]));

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

export function useJournalCloudAccountRow(owner: string | null) {
  const {access} = useJournalCloudAccess(owner);
  const [storage, setStorage] = useState<{owner: string; label: string} | null>(null);
  useEffect(() => {
    setStorage(null);
    if (!owner || access !== 'active') return;
    let current = true;
    readSubscriberStorageUsage(owner).then(({allocated, limit}) => {
      if (current) setStorage({owner, label: `${storageSize(allocated)} of ${storageSize(limit)} used, including pending uploads`});
    }).catch(() => { /* Account status is still available when the usage check fails. */ });
    return () => { current = false; };
  }, [owner, access]);

  switch (access) {
    case 'active':
      return {title: 'Journal Cloud Active', subtitle: storage && storage.owner === owner ? storage.label : 'Manage your cloud backups'};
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
