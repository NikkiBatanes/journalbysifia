import {useCallback, useRef, useState} from 'react';
import {AppState, DeviceEventEmitter} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {readJournalCloudBackupAccess, readSubscriberStorageUsage} from '../services/journalCloudEntitlementService';

import {journalCloudPlanTitle, useJournalCloudStoreReceipt} from './useJournalCloudStoreReceipt';

type VerifiedAccess = Awaited<ReturnType<typeof readJournalCloudBackupAccess>>;
type Access = VerifiedAccess | 'checking' | 'unavailable';

const activationCheckDelays = [3000, 10000, 20000];

export function useJournalCloudAccess(owner: string | null, hasPendingStorePlan = false) {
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
  const waitingForActivation = hasPendingStorePlan && access !== 'active' && access !== 'checking';

  useFocusEffect(useCallback(() => {
    if (!owner || !waitingForActivation) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    function schedule(account: string, attempt: number) {
      timer = setTimeout(async () => {
        if (AppState.currentState === 'active') {
          const before = revision.current;
          const status = await readJournalCloudBackupAccess(account).catch(() => null);
          // A manual restore, account change or newer access read takes precedence.
          if (!cancelled && revision.current === before && AppState.currentState === 'active' && status === 'active') {
            revision.current++;
            setResult({owner: account, access: status});
            return;
          }
        }
        if (!cancelled && attempt + 1 < activationCheckDelays.length) schedule(account, attempt + 1);
      }, activationCheckDelays[attempt]);
    }
    schedule(owner, 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [owner, waitingForActivation]));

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
    const changed = (owner: string) => {
      if (owner === activeOwner) void refresh(owner);
    };
    const subscription = DeviceEventEmitter.addListener('journalSubscriberBackupStored', changed);
    const deletion = DeviceEventEmitter.addListener('journalSubscriberBackupDeleted', changed);
    void refresh(activeOwner);
    return () => { revision++; subscription.remove(); deletion.remove(); };
  }, [activeOwner]));
  return storage && storage.owner === activeOwner ? storage.label : null;
}

export function useJournalCloudAccountRow(owner: string | null, storeOwner = owner) {
  const {storeReceipt, storeCheck} = useJournalCloudStoreReceipt(storeOwner);
  const {access} = useJournalCloudAccess(owner);
  const label = useSubscriberStorageLabel(access === 'active' ? owner : null);
  const subtitles: Record<Access, string | undefined> = {
    active: label ?? 'Manage your cloud backups',
    recovery_only: 'Restore backups during your 90-day recovery period',
    checking: 'Checking your subscription…',
    unavailable: 'Open to check your subscription again',
    inactive: undefined,
  };
  if (storeReceipt?.active) {
    const title = journalCloudPlanTitle(storeReceipt);
    if (access === 'active' || access === 'recovery_only') return {title, subtitle: subtitles[access]};
    return {title, subtitle: storeReceipt.sandboxStore ? 'Subscription active' : 'Verifying cloud backup access…'};
  }
  if (storeReceipt?.appStorePeriod && access === 'inactive') {
    return {title: journalCloudPlanTitle(storeReceipt), subtitle: 'Check backup access for this account'};
  }
  if (storeOwner && access === 'inactive' && storeCheck !== 'ready') {
    return {title: 'Journal Cloud', subtitle: subtitles[storeCheck === 'checking' ? 'checking' : 'unavailable']};
  }
  return {title: 'Journal Cloud', subtitle: subtitles[access]};
}
