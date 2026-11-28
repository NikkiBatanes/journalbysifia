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
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import Ionicons from 'react-native-vector-icons/Ionicons';

import HeaderBackButton from '../components/common/HeaderBackButton';
import ThemedText from '../components/common/ThemedText';
import {ENV} from '../config/environment';
import {useAuth} from '../context/IndustryStandardAuthContext';
import {
  journalCloudBillingService,
  toJournalCloudPlanSnapshots,
  validateJournalCloudOffering,
  type JournalCloudPlanSnapshot,
} from '../services/journalCloudBillingService';
import {Colors} from '../theme/colors';
import {triggerLightHaptic} from '../utils/haptics';
import {Logger} from '../utils/ProductionLogger';

const FEATURES = [
  'Automatic backup and sync across your devices',
  'Restore after reinstalling or moving to a new phone',
  'Journal-only entries, note blocks and compressed photos',
  '5 GB total storage for one private Journal Vault',
];

type CatalogIssue =
  | 'not_configured'
  | 'catalog_incomplete'
  | 'provider_unavailable'
  | null;

const JournalCloudScreen: React.FC = () => {
  const {user} = useAuth();
  const expectedEmail = Platform.select({
    ios: 'journal-first-device-qa-26@example.org',
    android: 'journal-first-android-qa-31@example.org',
  });
  const testerId = ENV.JOURNAL_CLOUD_STORE_TEST && expectedEmail &&
    user?.email_confirmed_at && user.email === expectedEmail ? user.id : null;
  return <JournalCloudPlans key={user?.id ?? 'guest'} testerId={testerId} signedIn={Boolean(user)} />;
};

function JournalCloudPlans({testerId, signedIn}: {testerId: string | null; signedIn: boolean}) {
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

  async function checkout(action: 'purchase' | 'restore') {
    if (!testerId || locked.current) return;
    if (journalCloudBillingService.getAuthenticatedUserId() !== testerId) {
      setStoreMessage('Your store account is connecting. Try again in a moment.');
      return;
    }
    locked.current = true;
    setBusy(true);
    setStoreMessage('');
    try {
      const receipt = action === 'purchase'
        ? (await journalCloudBillingService.purchasePlan(selectedBillingPeriod)).clientEntitlement
        : await journalCloudBillingService.restorePurchases();
      if (!mounted.current || journalCloudBillingService.getAuthenticatedUserId() !== testerId) return;
      if (!receipt.active) {
        setStoreMessage('The store returned no active Journal Cloud subscription for this account.');
      } else if (receipt.sandboxStore !== (Platform.OS === 'android' ? 'PLAY_STORE' : 'APP_STORE')) {
        setStoreMessage('This store did not return a matching sandbox receipt.');
      } else {
        setStoreMessage(action === 'restore' ? 'Sandbox subscription restored.' : 'Sandbox purchase confirmed.');
      }
    } catch (error) {
      if (mounted.current && journalCloudBillingService.getAuthenticatedUserId() === testerId) {
        const cancelled = error && typeof error === 'object' && 'userCancelled' in error && error.userCancelled === true;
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
    loadPlans();
  }, [loadPlans]);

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
        <HeaderBackButton
          accessibilityLabel="Close Journal Cloud"
          onPress={() => {
            triggerLightHaptic();
            navigation.goBack();
          }}
        />
        <ThemedText weight="semiBold" style={styles.headerTitle}>
          Journal Cloud
        </ThemedText>
        <View style={styles.headerPlaceholder} />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          {paddingBottom: Math.max(insets.bottom, 20) + 24},
        ]}
        showsVerticalScrollIndicator={false}>
        <View style={styles.previewBadge}>
          <Ionicons name="cloud-outline" size={15} color={Colors.sage} />
          <ThemedText weight="semiBold" style={styles.previewBadgeText}>
            OPTIONAL SUBSCRIPTION
          </ThemedText>
        </View>

        <View style={styles.heroIcon}>
          <Ionicons name="cloud-done-outline" size={42} color={Colors.sage} />
        </View>
        <ThemedText weight="bold" style={styles.title}>
          Protect your journal with Journal Cloud
        </ThemedText>
        <ThemedText style={styles.subtitle}>
          Add automatic cloud backup, recovery and device sync for your
          Journal-only entries, note blocks and compressed photos.
        </ThemedText>

        <View style={styles.boundaryCard}>
          <Ionicons
            name="phone-portrait-outline"
            size={22}
            color={Colors.sage}
          />
          <View style={styles.boundaryCopy}>
            <ThemedText weight="semiBold" style={styles.boundaryTitle}>
              Journal continues without a subscription
            </ThemedText>
            <ThemedText style={styles.boundaryText}>
              Your one-time app purchase includes journaling on this device.
              Journal Cloud is optional.
            </ThemedText>
          </View>
        </View>

        <ThemedText weight="semiBold" style={styles.sectionTitle}>
          What Journal Cloud protects
        </ThemedText>
        <View style={styles.featureCard}>
          {FEATURES.map(feature => (
            <View key={feature} style={styles.featureRow}>
              <View style={styles.checkIcon}>
                <Ionicons name="checkmark" size={15} color={Colors.hopeWhite} />
              </View>
              <ThemedText style={styles.featureText}>{feature}</ThemedText>
            </View>
          ))}
        </View>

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
          {testerId ? 'Internal store test. Sandbox purchases leave production cloud access closed.'
            : 'This is a preview of Journal Cloud plans. Checkout and cloud backup will be available at launch.'}
        </ThemedText>

        <TouchableOpacity
          disabled={!testerId || busy}
          onPress={() => checkout('restore')}
          accessibilityRole="button"
          accessibilityState={{disabled: !testerId || busy, busy}}
          accessibilityLabel={testerId ? 'Restore purchases' : 'Restore purchases, not yet available'}
          style={styles.restoreButton}>
          <ThemedText weight="semiBold" style={styles.restoreText}>
            Restore purchases{testerId ? '' : ' · Not yet available'}
          </ThemedText>
        </TouchableOpacity>

        {testerId && (busy || storeMessage) ? (
          <ThemedText accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.purchaseNotice}>
            {busy ? 'Waiting for the store…' : storeMessage}
          </ThemedText>
        ) : null}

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
    justifyContent: 'space-between',
  },
  headerTitle: {fontSize: 17, color: Colors.text},
  headerPlaceholder: {width: 42, height: 42},
  content: {paddingHorizontal: 22, paddingTop: 12},
  previewBadge: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 6,
    backgroundColor: Colors.anchorBlueLight,
    borderWidth: 1,
    borderColor: Colors.lightBorder,
  },
  previewBadgeText: {fontSize: 11, letterSpacing: 0.8, color: Colors.sage},
  heroIcon: {
    alignSelf: 'center',
    marginTop: 22,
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
  boundaryCard: {
    marginTop: 24,
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 16,
    borderRadius: 18,
    backgroundColor: Colors.anchorBlueLight,
    borderWidth: 1,
    borderColor: Colors.lightBorder,
  },
  boundaryCopy: {flex: 1, marginLeft: 12},
  boundaryTitle: {fontSize: 15, lineHeight: 20, color: Colors.text},
  boundaryText: {
    marginTop: 5,
    fontSize: 13,
    lineHeight: 20,
    color: Colors.textGray,
  },
  sectionTitle: {marginTop: 28, fontSize: 18, color: Colors.text},
  featureCard: {
    marginTop: 12,
    padding: 16,
    borderRadius: 18,
    backgroundColor: Colors.hopeWhite,
    borderWidth: 1,
    borderColor: Colors.lightBorder,
    gap: 14,
  },
  featureRow: {flexDirection: 'row', alignItems: 'flex-start'},
  checkIcon: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.sage,
    marginTop: 1,
  },
  featureText: {
    flex: 1,
    marginLeft: 11,
    fontSize: 14,
    lineHeight: 21,
    color: Colors.text,
  },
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
