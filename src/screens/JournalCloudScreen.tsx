import {isSavedNotePracticeAccount} from '../dev/savedNotePracticeAccount';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import {PURCHASES_ERROR_CODE} from 'react-native-purchases';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import Ionicons from 'react-native-vector-icons/Ionicons';

import HeaderCloseButton from '../components/common/HeaderCloseButton';
import ThemedText from '../components/common/ThemedText';
import {journalCloudAccountAccess} from '../services/journalCloudAccountAccess';
import {useAuth} from '../context/IndustryStandardAuthContext';
import {
  journalCloudBillingService,
  toJournalCloudPlanSnapshots,
  validateJournalCloudOffering,
  type JournalCloudPlanSnapshot,
} from '../services/journalCloudBillingService';
import SubscriberBackupHistory from '../components/journal/SubscriberBackupHistory';
import {journalCloudPlanTitle, useJournalCloudStoreReceipt} from '../hooks/useJournalCloudStoreReceipt';
import {useJournalCloudAccess, useSubscriberStorageLabel} from '../hooks/useJournalCloudAccess';
import {readSubscriberRecoveryDeadline, restoreJournalCloudServerAccess} from '../services/journalCloudEntitlementService';
import {Colors} from '../theme/colors';
import {ENV} from '../config/environment';
import {triggerLightHaptic} from '../utils/haptics';
import {Logger} from '../utils/ProductionLogger';

import SessionNoteBackupHistory from '../components/journal/SessionNoteBackupHistory';
import SavedSessionNoteVaultCheck from '../dev/SavedSessionNoteVaultCheck';



type CatalogIssue =
  | 'not_configured'
  | 'catalog_incomplete'
  | 'provider_unavailable'
  | null;

const accessHeadings = {
  inactive: ['Journal Cloud', 'Back up your journal and supported photos to your private 5 GB vault.'],
  active: ['Journal Cloud Active', 'Manage the backups in your private Journal Vault.'],
  recovery_only: ['Recover your cloud backups', 'Your subscription has ended. You can restore existing backups during the 90-day recovery period.'],
  checking: ['Journal Cloud', 'Checking your subscription…'],
  unavailable: ['Journal Cloud', 'We couldn’t check your subscription. Reconnect and try again.'],
} as const;

function RecoveryPeriod({owner}: {owner: string}) {
  const [deadline, setDeadline] = useState<Date | null>(null);
  useEffect(() => {
    let mounted = true;
    readSubscriberRecoveryDeadline(owner).then(
      date => { if (mounted) setDeadline(date); },
      () => { if (mounted) setDeadline(null); },
    );
    return () => { mounted = false; };
  }, [owner]);
  const text = deadline
    ? 'Restore your cloud backups before ' + deadline.toLocaleString(undefined, {
      year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }) + '.'
    : accessHeadings.recovery_only[1];
  return <ThemedText style={styles.subtitle}>{text}</ThemedText>;
}

const JournalCloudScreen: React.FC = () => {
  const {user} = useAuth();
  const [selectedBillingPeriod, setSelectedBillingPeriod] = useState<'monthly' | 'annual' | null>(null);
  const [offerOpen, setOfferOpen] = useState(false);
  const {testerId, productionPurchaseId, sandboxRestoreOnly, restoreId, subscriberId} = journalCloudAccountAccess(user);
  const pairedOwner = __DEV__ && user?.email_confirmed_at && (user.email === 'test@sifia.app'
    || isSavedNotePracticeAccount(user)) ? user.id : null;
  return <JournalCloudPlans offerOpen={offerOpen} setOfferOpen={setOfferOpen} historyOwner={subscriberId} pairedOwner={pairedOwner} editQueue={__DEV__ && isSavedNotePracticeAccount(user)} key={user?.id ?? 'guest'} testerId={testerId} productionPurchaseId={productionPurchaseId} restoreId={restoreId}
    accountEmail={user?.email?.trim() || null} sandboxRestoreOnly={sandboxRestoreOnly} signedIn={Boolean(user)} emailConfirmed={Boolean(user?.email_confirmed_at)}
    selectedBillingPeriod={selectedBillingPeriod} setSelectedBillingPeriod={setSelectedBillingPeriod} />;
};

function JournalCloudPlans({accountEmail, offerOpen, setOfferOpen, historyOwner, pairedOwner, editQueue, testerId, productionPurchaseId, restoreId, sandboxRestoreOnly, signedIn, emailConfirmed, selectedBillingPeriod, setSelectedBillingPeriod}: {
  accountEmail: string | null;
  offerOpen: boolean;
  setOfferOpen: (open: boolean) => void;
  historyOwner: string | null;
  pairedOwner: string | null;
  editQueue: boolean;
  testerId: string | null;
  productionPurchaseId: string | null;
  restoreId: string | null;
  sandboxRestoreOnly: boolean;
  signedIn: boolean;
  emailConfirmed: boolean;
  selectedBillingPeriod: 'monthly' | 'annual' | null;
  setSelectedBillingPeriod: React.Dispatch<React.SetStateAction<'monthly' | 'annual' | null>>;
}) {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const storeName = Platform.OS === 'android' ? 'Google Play' : 'App Store';
  const productionPurchaseEnabled = ENV.JOURNAL_CLOUD_PRODUCTION_PURCHASE;
  const canPurchase = Boolean(testerId || productionPurchaseId);
  const [plans, setPlans] = useState<JournalCloudPlanSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogIssue, setCatalogIssue] = useState<CatalogIssue>(null);
  const locked = useRef(false);
  const mounted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [storeMessage, setStoreMessage] = useState('');
  const [planDetailsOpen, setPlanDetailsOpen] = useState(false);
  const [managementError, setManagementError] = useState(false);
  const [showSupportEmail, setShowSupportEmail] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const {storeReceipt, storeCheck, checkStore, acceptReceipt} = useJournalCloudStoreReceipt(sandboxRestoreOnly ? null : restoreId, locked, true);
  const hasProductionPlan = storeReceipt?.active === true && storeReceipt.sandboxStore === null;
  const {access: backupAccess, refresh, acceptRestore} = useJournalCloudAccess(historyOwner, hasProductionPlan && !busy);
  const storageLabel = useSubscriberStorageLabel(backupAccess === 'active' ? historyOwner : null);
  const appStoreOnly = Boolean(storeReceipt?.appStorePeriod) && backupAccess !== 'active';
  const hasStorePlan = Boolean(storeReceipt?.active || appStoreOnly);
  const receiptConflict = !hasStorePlan && backupAccess !== 'active' && backupAccess !== 'recovery_only' &&
    journalCloudBillingService.hasPurchaseConflict(restoreId);
  const canShowOffer = !receiptConflict && backupAccess === 'inactive' && !hasStorePlan &&
    (!restoreId || sandboxRestoreOnly || storeCheck === 'ready');
  const showPlans = canShowOffer && offerOpen;
  useEffect(() => {
    if (hasStorePlan || backupAccess === 'active' || backupAccess === 'recovery_only') setOfferOpen(false);
  }, [hasStorePlan, backupAccess, setOfferOpen]);
  const waitingForStore = !receiptConflict && backupAccess === 'inactive' && !canShowOffer && !hasStorePlan;
  const storeUnavailable = waitingForStore && storeCheck === 'unavailable';
  const period = storeReceipt?.billingPeriod ?? (appStoreOnly ? storeReceipt?.appStorePeriod : null);
  const storeTitle = storeReceipt ? journalCloudPlanTitle(storeReceipt) : 'Journal Cloud';
  const canReadBackups = backupAccess === 'active' || backupAccess === 'recovery_only';

  const subscribed = hasStorePlan || backupAccess === 'active';
  const awaitingBackupAccess = subscribed && !canReadBackups;
  const purchaseAction = awaitingBackupAccess ? 'Check backup access' : 'Restore purchases';
  const checkedInactive = Boolean(restoreId && !sandboxRestoreOnly && canShowOffer);
  const accountPlanName = hasStorePlan && period ? storeTitle : subscribed ? 'Journal Cloud Active'
    : checkedInactive ? 'No active cloud plan found' : null;
  const expiration = storeReceipt?.expirationDate ? new Date(storeReceipt.expirationDate) : null;
  const billingDate = expiration && Number.isFinite(expiration.getTime()) ? expiration.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  }) : null;

  async function checkout(action: 'purchase' | 'restore') {
    const owner = action === 'restore' ? restoreId : (testerId ?? productionPurchaseId);
    if (!owner || locked.current || (action === 'purchase' && !selectedBillingPeriod)) return;
    if (journalCloudBillingService.getAuthenticatedUserId() !== owner) {
      setStoreMessage('Your store account is connecting. Try again in a moment.');
      return;
    }
    locked.current = true;
    setBusy(true);
    setStoreMessage('');
    let awaitingStore = true;
    let confirmedProductionPlan = false;
    try {
      // Check the Journal plan again before opening a billing sheet. It may have
      // become active since this screen opened, including on another device.
      let existingPlan = null;
      if (action === 'purchase' && productionPurchaseId === owner) {
        existingPlan = await journalCloudBillingService.getEntitlementSnapshot(owner, true).catch(() => null);
        if (!mounted.current || journalCloudBillingService.getAuthenticatedUserId() !== owner) return;
        if (existingPlan?.appStorePeriod) {
          acceptReceipt(existingPlan);
          return;
        }
        if (!existingPlan) {
          setStoreMessage('We couldn’t check your plan. Please try again.');
          return;
        }
      }
      const receipt = existingPlan?.active ? existingPlan : action === 'purchase'
        ? (await journalCloudBillingService.purchasePlan(selectedBillingPeriod!)).clientEntitlement
        : await journalCloudBillingService.restorePurchases();
      awaitingStore = false;
      if (!mounted.current || journalCloudBillingService.getAuthenticatedUserId() !== owner) return;
      const expectedStore = Platform.OS === 'android' ? 'PLAY_STORE' : 'APP_STORE';
      journalCloudBillingService.setPurchaseConflict(owner, false);
      if (sandboxRestoreOnly) {
        setStoreMessage(receipt.active
          ? 'The store returned an active subscription for the second test account. Check receipt ownership before continuing.'
          : 'The store returned no active Journal Cloud subscription for this account.');
        return;
      }
      if (testerId && receipt.active && receipt.sandboxStore !== expectedStore) {
        setStoreMessage('This store did not return a matching sandbox receipt.');
        return;
      }
      confirmedProductionPlan = historyOwner === owner && receipt.active && receipt.sandboxStore === null;
      acceptReceipt(receipt);
      if (receipt.appStorePeriod) {
        if (action === 'restore' && historyOwner === owner) {
          const access = await restoreJournalCloudServerAccess(owner);
          if (!mounted.current || journalCloudBillingService.getAuthenticatedUserId() !== owner) return;
          if (access !== 'retry_later') acceptRestore(access);
          if (access !== 'active') setStoreMessage('Your subscription is active in the App Store. We couldn’t confirm backup access for this Journal account.');
        }
        return;
      }
      if (action === 'purchase') {
        if (testerId) {
          setStoreMessage(receipt.active ? 'Subscription confirmed.' : 'The store returned no active Journal Cloud subscription for this account.');
          return;
        }
        if (!productionPurchaseId) return;
        if (receipt.sandboxStore) {
          setStoreMessage(receipt.active ? 'Subscription confirmed.' : 'No active subscription was found.');
          return;
        }
        const status = await restoreJournalCloudServerAccess(owner);
        if (!mounted.current || journalCloudBillingService.getAuthenticatedUserId() !== owner) return;
        if (historyOwner === owner && status !== 'retry_later') acceptRestore(status);
        if (confirmedProductionPlan && status !== 'active') return;
        if (status === 'active') {
          setStoreMessage('Your Journal Cloud subscription is active.');
        } else if (status === 'recovery_only') {
          setStoreMessage('Your subscription was verified. Existing backups are available during the 90-day recovery period.');
        } else if (status === 'retry_later') {
          setStoreMessage('Your payment is being checked. Try Restore purchases again in a minute.');
        } else {
          setStoreMessage('The store returned, but the server has not verified an active subscription yet. Try Restore purchases in a minute.');
        }
        return;
      }
      if (!testerId && receipt.sandboxStore) {
        setStoreMessage(receipt.active ? 'Journal Cloud subscription restored.' : 'No active subscription was found.');
        return;
      }
      const status = await restoreJournalCloudServerAccess(owner);
      if (!mounted.current || journalCloudBillingService.getAuthenticatedUserId() !== owner) return;
      if (historyOwner === owner && status !== 'retry_later') {
        acceptRestore(status);
      }
      if (confirmedProductionPlan && status !== 'active') return;
      if (status === 'retry_later') {
        setStoreMessage('A subscription check is already in progress. Try again in a minute.');
      } else if (testerId) {
        const storeResult = receipt.active ? 'Journal Cloud subscription restored.' : 'The store returned no active Journal Cloud subscription for this account.';
        setStoreMessage(status === 'inactive'
          ? storeResult
          : 'Unexpected result: production cloud access is active for this test account.');
      } else if (status === 'recovery_only') {
        setStoreMessage('Your subscription has ended. Your existing backups are within the 90-day recovery period.');
      } else {
        setStoreMessage(status === 'active'
          ? 'Journal Cloud subscription restored.'
          : 'No active Journal Cloud subscription was verified for this account.');
      }
    } catch (error) {
      if (mounted.current && journalCloudBillingService.getAuthenticatedUserId() === owner) {
        if (awaitingStore && error && typeof error === 'object' && 'code' in error &&
          (error.code === PURCHASES_ERROR_CODE.PRODUCT_ALREADY_PURCHASED_ERROR ||
           error.code === PURCHASES_ERROR_CODE.RECEIPT_ALREADY_IN_USE_ERROR ||
           error.code === PURCHASES_ERROR_CODE.RECEIPT_IN_USE_BY_OTHER_SUBSCRIBER_ERROR)) {
          setOfferOpen(false);
          // A device receipt can belong to someone else even when the signed-in
          // Journal account already has its own subscription on another store.
          if (historyOwner === owner) {
            const currentAccount = () => mounted.current && journalCloudBillingService.getAuthenticatedUserId() === owner;
            const accountPlan = await journalCloudBillingService.getEntitlementSnapshot(owner, true).catch(() => null);
            if (!currentAccount()) return;
            if (accountPlan?.active || accountPlan?.appStorePeriod) acceptReceipt(accountPlan);
            if (!accountPlan?.sandboxStore) {
              const access = await restoreJournalCloudServerAccess(owner).catch(() => 'retry_later' as const);
              if (!currentAccount()) return;
              if (access !== 'retry_later') acceptRestore(access);
              if (access === 'active' || access === 'recovery_only') {
                journalCloudBillingService.setPurchaseConflict(owner, false);
                return;
              }
            }
            if (accountPlan?.active) {
              journalCloudBillingService.setPurchaseConflict(owner, false);
              return;
            }
          }
          journalCloudBillingService.setPurchaseConflict(owner, true);
          setStoreMessage('');
          return;
        }
        if (confirmedProductionPlan && action === 'purchase') return;
        const cancelled = error && typeof error === 'object' && 'userCancelled' in error && error.userCancelled === true;
        if (action === 'restore') {
          setStoreMessage('We couldn’t verify your subscription. Try Restore purchases again in a minute.');
          return;
        }
        setStoreMessage(cancelled
          ? 'Checkout closed. If the store confirmed payment, tap Restore purchases.'
          : !awaitingStore
            ? 'The store returned your purchase. Tap Restore purchases to check your cloud backup access.'
            : 'The store could not confirm your subscription. Try Restore purchases.');
      }
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setCatalogIssue(null);
    try {
      const snapshot =
        await journalCloudBillingService.getCurrentOfferingSnapshot();
      const nextPlans = toJournalCloudPlanSnapshots(snapshot);
      const validationIssues = validateJournalCloudOffering(snapshot);
      setPlans(nextPlans);
      if (nextPlans.length === 0) {
        const issue = journalCloudBillingService.isConfigured()
          ? 'catalog_incomplete'
          : 'not_configured';
        setCatalogIssue(issue);
        Logger.warn('Journal Cloud offering is not ready for display', {
          component: 'JournalCloudScreen',
          issue,
          validationIssues,
        });
      }
    } catch (error) {
      setPlans([]);
      setCatalogIssue('provider_unavailable');
      Logger.warn('Journal Cloud offering could not be displayed', {
        component: 'JournalCloudScreen',
        reason: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (showPlans) loadPlans();
  }, [loadPlans, showPlans]);

  const openLegal = useCallback((url: string) => {
    triggerLightHaptic();
    Linking.openURL(url).catch(error => {
      Logger.warn('Journal Cloud legal link could not be opened', {
        component: 'JournalCloudScreen',
        reason: error instanceof Error ? error.message : String(error),
      });
    });
  }, []);

  const selectedPlan = plans.find(
    plan => plan.billingPeriod === selectedBillingPeriod,
  );

  const restoreButton = (
    <TouchableOpacity
      disabled={!restoreId || busy}
      onPress={() => checkout('restore')}
      accessibilityRole="button"
      accessibilityState={{disabled: !restoreId || busy, busy}}
      accessibilityLabel={restoreId ? purchaseAction : 'Restore purchases, not yet available'}
      style={[awaitingBackupAccess ? styles.primaryButton : styles.restoreButton, (!restoreId || busy) && styles.disabledRestore]}>
      <ThemedText weight="semiBold" style={awaitingBackupAccess ? styles.primaryButtonText : styles.restoreText}>
        {purchaseAction}{restoreId ? '' : ' · Not yet available'}
      </ThemedText>
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={Platform.OS === 'ios' ? ['left', 'right'] : ['top', 'left', 'right']}>
      <StatusBar barStyle="dark-content" />
      {Platform.OS !== 'ios' && <View style={styles.header}>
        <HeaderCloseButton
          accessibilityLabel="Close Journal Cloud"
          onPress={() => {
            triggerLightHaptic();
            navigation.goBack();
          }}
        />
      </View>}

      <ScrollView
        automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          {paddingBottom: Math.max(insets.bottom, 20) + 24},
        ]}
        showsVerticalScrollIndicator={false}>
        <ThemedText weight="bold" style={styles.title} accessibilityRole="header">
          {receiptConflict ? 'We couldn’t confirm your subscription' : backupAccess === 'recovery_only'
            ? accessHeadings.recovery_only[0] : 'Journal Cloud'}
        </ThemedText>
        {accountEmail && <ThemedText selectable style={styles.accountLine}>Signed in as {accountEmail}</ThemedText>}
        {accountPlanName && (
          <View style={styles.planSummary}>
            <ThemedText style={styles.summaryLabel}>{appStoreOnly ? 'App Store subscription' : 'Your current plan'}</ThemedText>
            <ThemedText weight="bold" style={styles.summaryTitle}>{accountPlanName}</ThemedText>
            {subscribed && <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded: planDetailsOpen}}
              onPress={() => setPlanDetailsOpen(!planDetailsOpen)} style={styles.planLink}>
              <ThemedText weight="semiBold" style={styles.retryButtonText}>{planDetailsOpen ? 'Hide plan details' : 'View plan details'}</ThemedText>
            </TouchableOpacity>}
            {subscribed && planDetailsOpen && <View style={styles.billingDetails}>
              <ThemedText weight="semiBold">{period === 'monthly' ? 'Monthly · Current plan' : period === 'annual' ? 'Annual · Current plan' : 'Active subscription'}</ThemedText>
              <ThemedText style={styles.settingDetail}>Includes 5 GB of encrypted cloud storage, automatic backup on phones you set up, and recovery from saved backups.</ThemedText>
              {billingDate && <ThemedText style={styles.settingDetail}>{storeReceipt?.willRenew ? 'Renews' : 'Access until'} {billingDate}</ThemedText>}
              {storeReceipt?.managementURL && <TouchableOpacity accessibilityRole="link" style={styles.planLink}
                onPress={() => Linking.openURL(storeReceipt.managementURL!).catch(() => setManagementError(true))}>
                <ThemedText weight="semiBold" style={styles.retryButtonText}>Manage subscription</ThemedText>
              </TouchableOpacity>}
              {managementError && <ThemedText accessibilityRole="alert">Open subscriptions in the store where you purchased your plan.</ThemedText>}
            </View>}
          </View>
        )}
        {backupAccess === 'recovery_only' && historyOwner ? (
          <RecoveryPeriod key={historyOwner} owner={historyOwner} />
        ) : awaitingBackupAccess ? (
          <View style={styles.planSummary}>
            <ThemedText weight="semiBold">Automatic backup</ThemedText>
            <ThemedText accessibilityLiveRegion="polite" style={styles.settingDetail}>{backupAccess === 'checking'
              ? 'Checking backup access…'
              : storeReceipt?.sandboxStore
                ? 'Cloud backup is unavailable with this test subscription.'
                : 'Waiting for account verification. Check access before setting up this phone.'}</ThemedText>
            <ThemedText style={styles.settingDetail}>Last cloud backup · Unavailable until access is confirmed</ThemedText>
            <ThemedText weight="semiBold" style={styles.restoreHeading}>Restore journal entries</ThemedText>
            <ThemedText style={styles.settingDetail}>Once you have access, choose a saved backup and preview the entries to restore.</ThemedText>
          </View>
        ) : (
          <ThemedText style={styles.subtitle}>{receiptConflict ? 'If you’ve already subscribed, we can help you find your plan.'
            : storeUnavailable ? 'We couldn’t check your store subscription. Try again to see your plan.'
            : waitingForStore ? 'Checking your store subscription…' : accessHeadings[backupAccess][1]}</ThemedText>
        )}
        {backupAccess === 'recovery_only' && hasProductionPlan && (
          <ThemedText style={styles.subtitle}>Your store plan is active. You can restore existing backups while Journal checks access for new backups.</ThemedText>
        )}
        {historyOwner && canReadBackups && <SubscriberBackupHistory key={historyOwner + backupAccess}
          owner={historyOwner} recoveryOnly={backupAccess === 'recovery_only'} />}
        {restoreButton}
        {restoreId && (busy || storeMessage) ? (
          <ThemedText accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.purchaseNotice}>
            {busy ? 'Waiting for the store…' : storeMessage}
          </ThemedText>
        ) : null}
        {canShowOffer && !showPlans && (
          <View style={styles.settingsRow}>
            <Ionicons name="cloud-upload-outline" size={23} color={Colors.sage} />
            <View style={styles.settingsCopy}>
              <ThemedText weight="semiBold">Automatic backup</ThemedText>
              <ThemedText style={styles.settingDetail}>Included with monthly and annual plans.</ThemedText>
              {canShowOffer && <TouchableOpacity accessibilityRole="button" onPress={() => { setOfferOpen(true); if (restoreId && !sandboxRestoreOnly) void checkStore(); }} style={styles.planLink}>
                <ThemedText weight="semiBold" style={styles.retryButtonText}>View cloud plans</ThemedText>
              </TouchableOpacity>}
            </View>
          </View>
        )}
        {(receiptConflict || appStoreOnly) && (
          <View style={styles.support}>
            <TouchableOpacity accessibilityRole="button" style={awaitingBackupAccess ? styles.restoreButton : styles.primaryButton}
              onPress={() => Linking.openURL('mailto:support@sifia.app?subject=Journal%20Cloud%20subscription').catch(() => setShowSupportEmail(true))}>
              <ThemedText weight="semiBold" style={awaitingBackupAccess ? styles.restoreText : styles.primaryButtonText}>Contact support</ThemedText>
            </TouchableOpacity>
            {showSupportEmail && <ThemedText selectable accessibilityLiveRegion="polite" style={styles.subtitle}>Email support@sifia.app for help with your subscription.</ThemedText>}
          </View>
        )}
        {storageLabel && <ThemedText accessibilityLiveRegion="polite" style={styles.subtitle}>{storageLabel}</ThemedText>}
        {(backupAccess === 'unavailable' || storeUnavailable) && (
          <TouchableOpacity accessibilityRole="button" onPress={storeUnavailable ? checkStore : refresh} style={styles.retryButton}>
            <ThemedText weight="semiBold" style={styles.retryButtonText}>Check again</ThemedText>
          </TouchableOpacity>
        )}


        {pairedOwner && <SessionNoteBackupHistory
          list={async () => {
            const service: typeof import('../dev/prepareSignedPractice') = require('../dev/prepareSignedPractice');
            await service.confirmPairedPracticeOwner(pairedOwner);
            return service.listPracticeBackups();
          }}
          preview={(id, code) => {
            const service: typeof import('../dev/checkSavedSessionNote') = require('../dev/checkSavedSessionNote');
            return service.reopenSavedPracticeSessionNote(pairedOwner, id, code);
          }}
          restore={(id, code, destination) => {
            const service: typeof import('../dev/checkSavedSessionNote') = require('../dev/checkSavedSessionNote');
            return service.addSavedPracticeSessionNote(pairedOwner, id, code, destination);
          }}
        />}

        {showPlans && (
          <>
            <ThemedText weight="semiBold" style={styles.sectionTitle}>
              Choose a plan
            </ThemedText>
            {loading ? (
              <View
                style={styles.catalogState}
                accessibilityLabel="Loading Journal Cloud prices">
                <ActivityIndicator size="small" color={Colors.sage} />
                <ThemedText style={styles.catalogStateText}>
                  Loading store prices…
                </ThemedText>
              </View>
            ) : catalogIssue ? (
              <View style={styles.catalogState}>
                <ThemedText weight="semiBold" style={styles.catalogStateTitle}>
                  {`${storeName} prices aren't available right now`}
                </ThemedText>
                {__DEV__ && (
                  <ThemedText style={styles.catalogDiagnosticText}>
                    {catalogIssue === 'not_configured'
                      ? `Developer note: rebuild the ${
                          Platform.OS === 'android' ? 'Android' : 'iOS'
                        } app so the local RevenueCat public key is included.`
                      : catalogIssue === 'catalog_incomplete'
                      ? 'Developer note: the current offering is missing or does not contain both expected plans.'
                      : `Developer note: ${storeName} or RevenueCat did not return the catalog. Check the debug log and retry.`}
                  </ThemedText>
                )}
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Retry loading Journal Cloud prices"
                  activeOpacity={0.7}
                  onPress={() => {
                    triggerLightHaptic();
                    loadPlans();
                  }}
                  style={styles.retryButton}>
                  <ThemedText weight="semiBold" style={styles.retryButtonText}>
                    Retry
                  </ThemedText>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.plans}>
                {plans.map(plan => {
                  const annual = plan.billingPeriod === 'annual';
                  const selected = plan.billingPeriod === selectedBillingPeriod;
                  return (
                    <TouchableOpacity
                      key={plan.productIdentifier}
                      accessibilityRole="radio"
                      disabled={busy}
                      accessibilityState={{selected, disabled: busy}}
                      accessibilityLabel={`${annual ? 'Annual' : 'Monthly'} plan, ${
                        plan.localizedPrice
                      }`}
                      activeOpacity={0.8}
                      onPress={() => {
                        triggerLightHaptic();
                        setSelectedBillingPeriod(plan.billingPeriod);
                      }}
                      style={[
                        styles.planCard,
                        selected && styles.selectedPlanCard,
                      ]}>
                      <View style={styles.planHeading}>
                        <View>
                          <ThemedText weight="semiBold" style={styles.planTitle}>
                            {annual ? 'Annual' : 'Monthly'}
                          </ThemedText>
                          <ThemedText style={styles.planCaption}>
                            {annual
                              ? 'Billed once each year'
                              : 'Billed every month'}
                          </ThemedText>
                        </View>
                        <View style={styles.planIndicators}>
                          <Ionicons
                            name={selected ? 'radio-button-on' : 'radio-button-off'}
                            size={21}
                            color={selected ? Colors.sage : Colors.textGray}
                          />
                        </View>
                      </View>
                      <View style={styles.priceRow}>
                        <ThemedText weight="bold" style={styles.price}>
                          {plan.localizedPrice}
                        </ThemedText>
                        <ThemedText style={styles.pricePeriod}>
                          /{annual ? 'year' : 'month'}
                        </ThemedText>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            {(!accountEmail || !emailConfirmed || testerId) && <View style={styles.accountExplanation}>
              <Ionicons
                name="person-circle-outline"
                size={22}
                color={Colors.sage}
              />
              <View style={styles.accountExplanationCopy}>
                <ThemedText
                  weight="semiBold"
                  style={styles.accountExplanationTitle}>
                  {signedIn
                    ? 'Your Journal account'
                    : 'Your siFia account'}
                </ThemedText>
                <ThemedText style={styles.accountExplanationText}>
                  {testerId ? 'Confirm only a Sandbox purchase or a Google Play test payment method in the store sheet.' : signedIn
                    ? productionPurchaseEnabled
                      ? emailConfirmed ? 'Your subscription and backups will belong to this account.' : 'Confirm your email to subscribe with this account.'
                      : 'When subscriptions open, your backups will belong to the account you’re signed in to.'
                    : productionPurchaseEnabled
                      ? 'Choose a plan, then create an account or sign in with your existing siFia account.'
                      : 'When subscriptions open, you can create an account here. Already use siFia? Sign in with that account.'}
                </ThemedText>
              </View>
            </View>}

            <ThemedText style={styles.purchaseNotice}>
              Your one-time app purchase includes journaling on this device. Cloud backups are billed separately.
            </ThemedText>

            {(testerId || !productionPurchaseEnabled) && (
              <ThemedText style={styles.purchaseNotice}>
                {testerId ? 'Internal store test. Sandbox purchases leave production cloud access closed.'
                  : 'This is a preview of Journal Cloud plans. Checkout and cloud backup will be available at launch.'}
              </ThemedText>
            )}
          </>
        )}



        {(testerId || pairedOwner) && <SavedSessionNoteVaultCheck owner={(pairedOwner ?? testerId)!} paired={Boolean(pairedOwner)} editQueue={editQueue} />}

        <View style={styles.legalRow}>
          <TouchableOpacity
            accessibilityRole="link"
            onPress={() => openLegal('https://sifia.app/legal/terms')}>
            <ThemedText style={styles.legalLink}>Terms</ThemedText>
          </TouchableOpacity>
          <ThemedText style={styles.legalDot}>•</ThemedText>
          <TouchableOpacity
            accessibilityRole="link"
            onPress={() => openLegal('https://sifia.app/legal/privacy')}>
            <ThemedText style={styles.legalLink}>Privacy</ThemedText>
          </TouchableOpacity>
        </View>
      </ScrollView>
      {showPlans && (
        <View style={[styles.offerFooter, {paddingBottom: Math.max(insets.bottom, 12)}]}>
          <TouchableOpacity
            disabled={!selectedPlan || (!canPurchase && (!productionPurchaseEnabled || signedIn)) || busy || (signedIn && !emailConfirmed)}
            accessibilityRole="button"
            accessibilityState={{disabled: !selectedPlan || (!canPurchase && (!productionPurchaseEnabled || signedIn)) || busy || (signedIn && !emailConfirmed), busy}}
            accessibilityLabel={!selectedBillingPeriod && (canPurchase || (!signedIn && productionPurchaseEnabled)) ? 'Choose a billing period' : !signedIn && productionPurchaseEnabled
              ? 'Get the plan. Create an account or sign in first.'
              : canPurchase
                ? `Get the ${selectedBillingPeriod} plan`
                : 'Subscription checkout coming soon'}
            onPress={() => {
              if (!signedIn && productionPurchaseEnabled) {
                navigation.navigate('Auth', {screen: 'Register', params: {fromJournalCloud: true}});
                return;
              }
              checkout('purchase');
            }}
            style={[styles.primaryButton, (!selectedPlan || (!canPurchase && (!productionPurchaseEnabled || signedIn)) || busy || (signedIn && !emailConfirmed)) && styles.disabledButton]}>
            <ThemedText weight="semiBold" style={((canPurchase || (!signedIn && productionPurchaseEnabled)) && !busy && (!signedIn || emailConfirmed)) ? styles.primaryButtonText : styles.disabledButtonText}>
              {!selectedPlan
                ? loading ? 'Loading plans…' : plans.length ? 'Choose a billing period' : 'Plans unavailable'
                : !signedIn && productionPurchaseEnabled
                  ? 'Get the plan'
                  : canPurchase
                    ? `Get the ${selectedBillingPeriod} plan`
                    : productionPurchaseEnabled && !emailConfirmed
                      ? 'Confirm your email to continue'
                      : 'Coming soon'}
            </ThemedText>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Not now. Close Journal Cloud offer."
            onPress={() => {
              triggerLightHaptic();
              setOfferOpen(false);
              setSelectedBillingPeriod(null);
            }}
            style={styles.notNowButton}>
            <ThemedText weight="semiBold" style={styles.notNowText}>Not now</ThemedText>
          </TouchableOpacity>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {flex: 1, backgroundColor: Colors.lightBackground},
  header: {
    minHeight: 56,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  content: {alignSelf: 'center', width: '100%', maxWidth: 560, paddingHorizontal: 20, paddingTop: 12},
  accountLine: {textAlign: 'center', marginTop: 4, fontSize: 14, color: Colors.textGray},
  planSummary: {marginTop: 18, paddingHorizontal: 18, paddingVertical: 14, borderRadius: 16,
    backgroundColor: Colors.hopeWhite, borderColor: Colors.lightBorder, borderWidth: 1},
  restoreHeading: {marginTop: 14},
  summaryLabel: {fontSize: 14, color: Colors.textGray},
  summaryTitle: {fontSize: 21, lineHeight: 28, color: Colors.text, marginTop: 3},
  billingDetails: {paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderColor: Colors.lightBorder},
  title: {
    marginTop: 18,
    fontSize: 30,
    lineHeight: 38,
    color: Colors.text,
    textAlign: 'center',
  },
  subtitle: {
    marginTop: 10,
    fontSize: 15,
    lineHeight: 23,
    color: Colors.textGray,
    textAlign: 'center',
  },
  settingsRow: {flexDirection: 'row', alignItems: 'center', marginTop: 14, padding: 16, borderRadius: 16,
    borderWidth: 1, borderColor: Colors.lightBorder, backgroundColor: Colors.hopeWhite},
  settingsCopy: {flex: 1, marginHorizontal: 12},
  settingDetail: {marginTop: 4, fontSize: 14, color: Colors.textGray},
  planLink: {alignSelf: 'flex-start', justifyContent: 'center', minHeight: 44},
  sectionTitle: {marginTop: 28, fontSize: 18, color: Colors.text},
  catalogState: {
    marginTop: 12,
    minHeight: 126,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
    borderRadius: 18,
    backgroundColor: Colors.hopeWhite,
    borderWidth: 1,
    borderColor: Colors.lightBorder,
  },
  catalogStateTitle: {fontSize: 15, textAlign: 'center', color: Colors.text},
  catalogStateText: {
    marginTop: 8,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    color: Colors.textGray,
  },
  catalogDiagnosticText: {
    marginTop: 10,
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
    color: Colors.textGray,
  },
  retryButton: {
    marginTop: 14,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: Colors.anchorBlueLight,
  },
  retryButtonText: {fontSize: 14, color: Colors.sage},
  plans: {marginTop: 12, gap: 12},
  planCard: {
    padding: 17,
    borderRadius: 18,
    backgroundColor: Colors.hopeWhite,
    borderWidth: 1,
    borderColor: Colors.lightBorder,
  },
  selectedPlanCard: {borderWidth: 2, borderColor: Colors.sage},
  planHeading: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  planTitle: {fontSize: 17, color: Colors.text},
  planCaption: {marginTop: 3, fontSize: 12, color: Colors.textGray},
  planIndicators: {flexDirection: 'row', alignItems: 'center', gap: 8},
  priceRow: {marginTop: 17, flexDirection: 'row', alignItems: 'baseline'},
  price: {fontSize: 25, color: Colors.text},
  pricePeriod: {marginLeft: 5, fontSize: 13, color: Colors.textGray},
  primaryButton: {
    minHeight: 52,
    borderRadius: 16,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.sage,
    gap: 8,
  },
  primaryButtonText: {fontSize: 16, color: Colors.hopeWhite},
  offerFooter: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 560,
    paddingTop: 12,
    paddingHorizontal: 22,
    backgroundColor: Colors.lightBackground,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: Colors.lightBorder,
  },
  notNowButton: {
    minHeight: 42,
    marginTop: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notNowText: {fontSize: 14, color: Colors.textGray},
  accountExplanation: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 16,
    borderRadius: 18,
    backgroundColor: Colors.anchorBlueLight,
    borderWidth: 1,
    borderColor: Colors.lightBorder,
  },
  accountExplanationCopy: {flex: 1, marginLeft: 11},
  accountExplanationTitle: {fontSize: 15, lineHeight: 20, color: Colors.text},
  accountExplanationText: {
    marginTop: 4,
    fontSize: 13,
    lineHeight: 20,
    color: Colors.textGray,
  },
  disabledButton: {backgroundColor: Colors.lightGray},
  disabledButtonText: {fontSize: 15, color: Colors.textGray},
  purchaseNotice: {
    marginTop: 12,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    color: Colors.textGray,
  },
  restoreButton: {
    alignSelf: 'center',
    marginTop: 18,
    minHeight: 44,
    justifyContent: 'center',
  },
  support: {alignSelf: 'center', marginTop: 20},
  disabledRestore: {opacity: 0.5},
  restoreText: {fontSize: 14, color: Colors.sage},
  legalRow: {
    marginTop: 18,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
  },
  legalLink: {
    fontSize: 12,
    color: Colors.sage,
    textDecorationLine: 'underline',
  },
  legalDot: {fontSize: 12, color: Colors.textGray},
});

export default JournalCloudScreen;
