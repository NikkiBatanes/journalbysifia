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
import SubscriberFirstPhone from '../components/journal/SubscriberFirstPhone';
import SubscriberBackupHistory from '../components/journal/SubscriberBackupHistory';
import {useJournalCloudAccess, useSubscriberStorageLabel} from '../hooks/useJournalCloudAccess';
import {readSubscriberRecoveryDeadline, restoreJournalCloudServerAccess} from '../services/journalCloudEntitlementService';
import {Colors} from '../theme/colors';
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
  inactive: ['Protect your journal with Journal Cloud', 'Get 5 GB to back up your entries, note blocks and compressed photos automatically. Sync across devices and restore your journal on a new phone.'],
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
  const {testerId, sandboxRestoreOnly, restoreId, subscriberId} = journalCloudAccountAccess(user);
  const pairedOwner = __DEV__ && user?.email_confirmed_at && (user.email === 'test@sifia.app'
    || isSavedNotePracticeAccount(user)) ? user.id : null;
  return <JournalCloudPlans historyOwner={subscriberId} pairedOwner={pairedOwner} editQueue={__DEV__ && isSavedNotePracticeAccount(user)} key={user?.id ?? 'guest'} testerId={testerId} restoreId={restoreId}
    sandboxRestoreOnly={sandboxRestoreOnly} signedIn={Boolean(user)} />;
};

function JournalCloudPlans({historyOwner, pairedOwner, editQueue, testerId, restoreId, sandboxRestoreOnly, signedIn}: {
  historyOwner: string | null;
  pairedOwner: string | null;
  editQueue: boolean;
  testerId: string | null;
  restoreId: string | null;
  sandboxRestoreOnly: boolean;
  signedIn: boolean;
}) {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const storeName = Platform.OS === 'android' ? 'Google Play' : 'App Store';
  const [plans, setPlans] = useState<JournalCloudPlanSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogIssue, setCatalogIssue] = useState<CatalogIssue>(null);
  const [selectedBillingPeriod, setSelectedBillingPeriod] = useState<
    'monthly' | 'annual'
  >('annual');

  const locked = useRef(false);
  const mounted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [storeMessage, setStoreMessage] = useState('');
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const {access: backupAccess, refresh, acceptRestore} = useJournalCloudAccess(historyOwner);
  const storageLabel = useSubscriberStorageLabel(backupAccess === 'active' ? historyOwner : null);
  const showPlans = backupAccess === 'inactive';
  const canReadBackups = backupAccess === 'active' || backupAccess === 'recovery_only';

  async function checkout(action: 'purchase' | 'restore') {
    const owner = action === 'restore' ? restoreId : testerId;
    if (!owner || locked.current) return;
    if (journalCloudBillingService.getAuthenticatedUserId() !== owner) {
      setStoreMessage('Your store account is connecting. Try again in a moment.');
      return;
    }
    locked.current = true;
    setBusy(true);
    setStoreMessage('');
    let awaitingStore = true;
    try {
      const receipt = action === 'purchase'
        ? (await journalCloudBillingService.purchasePlan(selectedBillingPeriod)).clientEntitlement
        : await journalCloudBillingService.restorePurchases();
      awaitingStore = false;
      if (!mounted.current || journalCloudBillingService.getAuthenticatedUserId() !== owner) return;
      const expectedStore = Platform.OS === 'android' ? 'PLAY_STORE' : 'APP_STORE';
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
      if (action === 'purchase') {
        setStoreMessage(receipt.active ? 'Sandbox purchase confirmed.' : 'The store returned no active Journal Cloud subscription for this account.');
        return;
      }
      if (!testerId && receipt.sandboxStore) {
        setStoreMessage('This receipt is for a store test.');
        return;
      }
      const status = await restoreJournalCloudServerAccess(owner);
      if (!mounted.current || journalCloudBillingService.getAuthenticatedUserId() !== owner) return;
      if (historyOwner === owner && status !== 'retry_later') {
        acceptRestore(status);
      }
      if (status === 'retry_later') {
        setStoreMessage('A subscription check is already in progress. Try again in a minute.');
      } else if (testerId) {
        const storeResult = receipt.active ? 'Sandbox subscription restored.' : 'The store returned no active Journal Cloud subscription for this account.';
        setStoreMessage(status === 'inactive'
          ? storeResult + ' The server confirmed production cloud access is off.'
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
          (error.code === PURCHASES_ERROR_CODE.RECEIPT_ALREADY_IN_USE_ERROR ||
           error.code === PURCHASES_ERROR_CODE.RECEIPT_IN_USE_BY_OTHER_SUBSCRIBER_ERROR)) {
          setStoreMessage('Sign in to the Journal account you used to subscribe, then tap Restore purchases. You can reset your password from the sign-in screen.');
          return;
        }
        const cancelled = error && typeof error === 'object' && 'userCancelled' in error && error.userCancelled === true;
        if (action === 'restore') {
          setStoreMessage('We couldn’t verify your subscription. Try Restore purchases again in a minute.');
          return;
        }
        setStoreMessage(cancelled
          ? 'Checkout closed. If the store confirmed payment, tap Restore purchases.'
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

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <StatusBar
        barStyle="dark-content"
        backgroundColor={Colors.lightBackground}
      />
      <View style={styles.header}>
        <HeaderCloseButton
          accessibilityLabel="Close Journal Cloud"
          onPress={() => {
            triggerLightHaptic();
            navigation.goBack();
          }}
        />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          {paddingBottom: Math.max(insets.bottom, 20) + 24},
        ]}
        showsVerticalScrollIndicator={false}>
        <View style={styles.heroIcon}>
          <Ionicons name="cloud-done-outline" size={42} color={Colors.sage} />
        </View>
        <ThemedText weight="bold" style={styles.title}>
          {accessHeadings[backupAccess][0]}
        </ThemedText>
        {backupAccess === 'recovery_only' && historyOwner ? (
          <RecoveryPeriod key={historyOwner} owner={historyOwner} />
        ) : (
          <ThemedText style={styles.subtitle}>{accessHeadings[backupAccess][1]}</ThemedText>
        )}
        {storageLabel && <ThemedText accessibilityLiveRegion="polite" style={styles.subtitle}>{storageLabel}</ThemedText>}
        {backupAccess === 'unavailable' && (
          <TouchableOpacity accessibilityRole="button" onPress={refresh} style={styles.retryButton}>
            <ThemedText weight="semiBold" style={styles.retryButtonText}>Check again</ThemedText>
          </TouchableOpacity>
        )}

        {historyOwner && canReadBackups && <SubscriberFirstPhone key={historyOwner + backupAccess}
          owner={historyOwner} recoveryOnly={backupAccess === 'recovery_only'} />}
        {historyOwner && canReadBackups && <SubscriberBackupHistory key={historyOwner} owner={historyOwner} />}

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
            <ThemedText style={styles.storePriceNote}>
              {`Your ${storeName} shows the final price for your country.`}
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
                <ThemedText style={styles.catalogStateText}>
                  Pricing will appear here when the secure store connection is
                  ready. Your local journal is not affected.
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
                        annual && styles.recommendedPlan,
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
                          {annual && (
                            <View style={styles.valueBadge}>
                              <ThemedText
                                weight="semiBold"
                                style={styles.valueBadgeText}>
                                BEST VALUE
                              </ThemedText>
                            </View>
                          )}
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

            {selectedPlan && (
              <TouchableOpacity
                disabled={!testerId || busy}
                accessibilityRole="button"
                accessibilityState={{disabled: !testerId || busy, busy}}
                accessibilityLabel={`Continue with ${selectedBillingPeriod}${testerId ? '' : ', not yet available'}`}
                onPress={() => checkout('purchase')}
                style={[styles.primaryButton, (!testerId || busy) && styles.disabledButton]}>
                <ThemedText weight="semiBold" style={testerId && !busy ? styles.primaryButtonText : styles.disabledButtonText}>
                  Continue with {selectedBillingPeriod === 'annual' ? 'Annual' : 'Monthly'}
                  {testerId ? '' : ' · Coming soon'}
                </ThemedText>
              </TouchableOpacity>
            )}

            <View style={styles.accountExplanation}>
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
                    : 'An account for your backups'}
                </ThemedText>
                <ThemedText style={styles.accountExplanationText}>
                  {testerId ? 'Confirm only a Sandbox purchase or a Google Play test payment method in the store sheet.' : signedIn
                    ? 'When subscriptions open, your backups will belong to the account you’re signed in to.'
                    : 'When subscriptions open, you can create an account here. Already use siFia? Sign in with that account.'}
                </ThemedText>
              </View>
            </View>

            <ThemedText style={styles.purchaseNotice}>
              Your one-time app purchase includes journaling on this device.
              Journal Cloud is optional.
            </ThemedText>

            <ThemedText style={styles.purchaseNotice}>
              {testerId ? 'Internal store test. Sandbox purchases leave production cloud access closed.'
                : 'This is a preview of Journal Cloud plans. Checkout and cloud backup will be available at launch.'}
            </ThemedText>
          </>
        )}

        <TouchableOpacity
          disabled={!restoreId || busy}
          onPress={() => checkout('restore')}
          accessibilityRole="button"
          accessibilityState={{disabled: !restoreId || busy, busy}}
          accessibilityLabel={restoreId ? 'Restore purchases' : 'Restore purchases, not yet available'}
          style={styles.restoreButton}>
          <ThemedText weight="semiBold" style={styles.restoreText}>
            Restore purchases{restoreId ? '' : ' · Not yet available'}
          </ThemedText>
        </TouchableOpacity>

        {restoreId && (busy || storeMessage) ? (
          <ThemedText accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.purchaseNotice}>
            {busy ? 'Waiting for the store…' : storeMessage}
          </ThemedText>
        ) : null}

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
  content: {paddingHorizontal: 22, paddingTop: 12},
  heroIcon: {
    alignSelf: 'center',
    width: 76,
    height: 76,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.hopeWhite,
    borderWidth: 1,
    borderColor: Colors.lightBorder,
  },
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
  sectionTitle: {marginTop: 28, fontSize: 18, color: Colors.text},
  storePriceNote: {
    marginTop: 5,
    fontSize: 13,
    lineHeight: 19,
    color: Colors.textGray,
  },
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
  recommendedPlan: {backgroundColor: Colors.anchorBlueLight},
  selectedPlanCard: {borderWidth: 2, borderColor: Colors.sage},
  planHeading: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  planTitle: {fontSize: 17, color: Colors.text},
  planCaption: {marginTop: 3, fontSize: 12, color: Colors.textGray},
  valueBadge: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: Colors.sage,
  },
  valueBadgeText: {fontSize: 10, letterSpacing: 0.6, color: Colors.hopeWhite},
  planIndicators: {flexDirection: 'row', alignItems: 'center', gap: 8},
  priceRow: {marginTop: 17, flexDirection: 'row', alignItems: 'baseline'},
  price: {fontSize: 25, color: Colors.text},
  pricePeriod: {marginLeft: 5, fontSize: 13, color: Colors.textGray},
  primaryButton: {
    minHeight: 52,
    marginTop: 22,
    borderRadius: 16,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.sage,
    gap: 8,
  },
  primaryButtonText: {fontSize: 16, color: Colors.hopeWhite},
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
    paddingVertical: 8,
    opacity: 0.6,
  },
  restoreText: {fontSize: 13, color: Colors.textGray},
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
