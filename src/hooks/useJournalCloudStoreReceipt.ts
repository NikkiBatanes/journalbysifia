import {useCallback, useRef, useState, type RefObject} from 'react';
import {AppState} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {journalCloudBillingService, type JournalCloudEntitlementSnapshot} from '../services/journalCloudBillingService';

type StoreState = {
  owner: string;
  status: 'checking' | 'ready' | 'unavailable';
  receipt: JournalCloudEntitlementSnapshot | null;
};

export function journalCloudPlanTitle(receipt: JournalCloudEntitlementSnapshot) {
  const period = receipt.billingPeriod ?? receipt.appStorePeriod;
  if (period === 'monthly') return 'Journal Cloud Monthly';
  if (period === 'annual') return 'Journal Cloud Annual';
  return 'Journal Cloud subscription';
}

export function useJournalCloudStoreReceipt(owner: string | null, checkoutLock?: RefObject<boolean>, refreshAccount = false) {
  const [state, setState] = useState<StoreState | null>(null);
  const revision = useRef(0);
  const checkStore = useCallback(async () => {
    if (!owner || checkoutLock?.current) return;
    const request = ++revision.current;
    const update = (status: StoreState['status'], receipt?: JournalCloudEntitlementSnapshot) => {
      if (request !== revision.current) return;
      setState(previous => ({owner, status, receipt: receipt ?? (previous?.owner === owner ? previous.receipt : null)}));
    };
    update('checking');
    try {
      const receipt = await journalCloudBillingService.getEntitlementSnapshot(owner, refreshAccount);
      if (receipt) update('ready', receipt);
      else update('unavailable');
    } catch {
      update('unavailable');
    }
  }, [owner, checkoutLock, refreshAccount]);

  useFocusEffect(useCallback(() => {
    if (!owner) return;
    void checkStore();
    const listener = AppState.addEventListener('change', status => {
      if (status === 'active') void checkStore();
    });
    return () => { revision.current++; listener?.remove(); };
  }, [owner, checkStore]));

  const acceptReceipt = (receipt: JournalCloudEntitlementSnapshot) => {
    if (!owner) return;
    revision.current++;
    setState({owner, status: 'ready', receipt});
  };
  const current = state?.owner === owner ? state : null;
  return {storeReceipt: current?.receipt ?? null, storeCheck: current?.status ?? 'checking', checkStore, acceptReceipt};
}
