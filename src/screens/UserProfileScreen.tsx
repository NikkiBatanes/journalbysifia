import LocalBackupReminderPreference from '../components/journal/LocalBackupReminderPreference';
import {localBackupAvailable} from '../services/localBackupReminder';
import type {BottomTabParamList} from '../navigation/types';
import {journalCloudAccountAccess} from '../services/journalCloudAccountAccess';
import {useJournalCloudAccountRow} from '../hooks/useJournalCloudAccess';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Logger } from '../utils/ProductionLogger';
import DateTimePicker from '@react-native-community/datetimepicker';
import Ionicons from 'react-native-vector-icons/Ionicons';
import {
  AccessibilityInfo,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Dimensions,
  Animated,
  Easing,
  RefreshControl,
  Alert,
  Linking,
  Platform,
  Share,
  TextInput,
  Modal,
  Pressable,
  Switch,
  Image,
  Keyboard,
} from 'react-native';
import { useFocusEffect, useRoute } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import HeaderBackButton from '../components/common/HeaderBackButton';
import { experiencePreferences } from '../services/experiencePreferences';
import { initSound, releaseSound } from '../utils/soundUtils';
import { supabase } from '../services/supabaseClient';

import { useAuth } from '../context/IndustryStandardAuthContext';
import { withErrorBoundary } from '../components/ErrorBoundary/withErrorBoundary';
import { userApi } from '../services/userApi';
import ProfileHeader from '../components/profile/ProfileHeader';
import FaithfulRhythmsCard from '../components/dashboard/FaithfulRhythmsCard';
import { pickImageLocal, uploadAvatar } from '../services/avatarService';
import { accountDeletionService } from '../services/accountDeletionService';
import PlatformPageSheetModal from '../components/common/PlatformPageSheetModal';
import { UserPreferences } from '../types/auth';
import { Colors } from '../theme/colors';
import { useTheme } from '../theme/ThemeContext';
import { notificationManagementService, NotificationPreferences } from '../services/notificationManagementService';
import { useScreenStatusBar } from '../hooks/useScreenStatusBar';
// POST-LAUNCH: import { useFamilySubscription } from '../hooks/useFamilySubscription';
import { reportBug } from '../services/bugReportService';
import { reportFeature } from '../services/featureRequestService';
import { triggerLightHaptic, triggerSelectionHaptic, triggerSuccessHaptic } from '../utils/haptics';
import { pushNotificationService } from '../services/pushNotificationService';
import { navigateFromRoot } from '../utils/navigationHelpers';
import { openStoreReview } from '../services/reviewPromptService';
import { replaceStoredUserNameInPlaybooks } from '../services/supabaseApiNormalized';
import { useQueryClient } from '@tanstack/react-query';
import {prefetchDashboardScriptures} from '../services/dashboardScripturePrefetchService';
import {getJournalOnboardingSetup, saveJournalOnboardingSetup} from '../services/journalOnboardingState';
import {gospelStorage} from '../storage/gospelStorage';
import {getNewLifeDayCopy} from '../utils/newLifeDayCopy';
import {
  noteBlockPreferences,
  useNoteBlockPreferences,
} from '../services/noteBlockPreferences';
import {
  NOTE_BLOCK_CATEGORIES,
  NOTE_BLOCK_REGISTRY,
  type SelectableJournalBlockKind,
} from '../components/journal/shared/journalBlocks';
import {NoteBlockCatalogPreview} from '../components/journal/shared/NoteBlockCatalogPreview';
import DraggableJournalBlock from '../components/journal/shared/DraggableJournalBlock';
import {
  reorderJournalBlock,
  resolveJournalBlockDropIndex,
} from '../components/journal/shared/journalBlockOperations';

const { width } = Dimensions.get('window');

// Store metadata for review links
// App Store ID from sifia.app
const APPLE_APP_ID = '6751785713';
// Android package is already defined in app.json and native; keep here for clarity
const ANDROID_PACKAGE = 'app.journal.sifia';
const MORE_ENTRY_COUNT = 12;
const MORE_ENTRY_STAGGER_MS = 55;
const FAVORITE_ORDER_GAP = 8;
const PERSONALIZABLE_NOTE_BLOCKS = Object.values(NOTE_BLOCK_REGISTRY).filter(
  definition => definition.selectable,
);

interface Props {
  navigation: any;
}

const LocalBackup = localBackupAvailable
  ? require('../dev/SampleLocalBackup').default : null;

const UserProfileScreen: React.FC<Props> = ({ navigation }) => {
  const noteBlockPreferenceSnapshot = useNoteBlockPreferences();
  const { user, signOut, updatePreferences, preferences: savedPreferences, profile: savedProfile, updateProfile } = useAuth();
  const {subscriberId: cloudOwner} = journalCloudAccountAccess(user);
  const cloudRow = useJournalCloudAccountRow(cloudOwner);
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const route = useRoute();
  const isMoreTab = route.name === 'More';
  const profileScroll = useRef<ScrollView>(null);
  const [backupTop, setBackupTop] = useState<number | null>(null);
  const openLocalBackup = isMoreTab && (route.params as BottomTabParamList['More'])?.openLocalBackup;
  useFocusEffect(useCallback(() => {
    if (openLocalBackup && backupTop !== null && profileScroll.current) {
      profileScroll.current.scrollTo({y: Math.max(0, backupTop - insets.top), animated: false});
      navigation.setParams({openLocalBackup: undefined});
    }
  }, [openLocalBackup, backupTop, insets.top, navigation]));
  const isAndroidSheet = Platform.OS === 'android' && !isMoreTab;
  const theme = useTheme();
  const font = useMemo(() => ({ fontFamily: theme.fontFamily }), [theme.fontFamily]);
  // More scrolls beneath the status bar; the separate Android profile modal
  // uses light status-bar text over its dimmed backdrop.
  useScreenStatusBar(isAndroidSheet ? 'light' : 'dark', isMoreTab || isAndroidSheet ? 'transparent' : Colors.hopeWhite);
  const androidBackdropOpacity = useRef(new Animated.Value(0)).current;
  const androidSheetTranslateY = useRef(new Animated.Value(Dimensions.get('window').height)).current;
  const androidDismissedRef = useRef(false);
  const entryAnimations = useRef(
    Array.from({ length: MORE_ENTRY_COUNT }, () => new Animated.Value(0))
  ).current;
  const [hasSavedNewLifeDayDate, setHasSavedNewLifeDayDate] = useState(false);
  const newLifeDayCopy = getNewLifeDayCopy(hasSavedNewLifeDayDate);

  // Replay the entrance whenever More becomes the active tab. Each content
  // group rises and overshoots slightly, producing a quick staggered bounce.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      let entrance: Animated.CompositeAnimation | null = null;

      gospelStorage.getForMeDaySettings()
        .then(settings => {
          if (active) {
            setHasSavedNewLifeDayDate(Boolean(settings?.spiritualBirthday));
          }
        })
        .catch(() => {});

      entryAnimations.forEach(value => {
        value.stopAnimation();
        value.setValue(0);
      });

      AccessibilityInfo.isReduceMotionEnabled()
        .then(reduceMotion => {
          if (!active) { return; }

          if (reduceMotion) {
            entryAnimations.forEach(value => value.setValue(1));
            return;
          }

          entrance = Animated.stagger(
            MORE_ENTRY_STAGGER_MS,
            entryAnimations.map(value => Animated.spring(value, {
              toValue: 1,
              stiffness: 240,
              damping: 15,
              mass: 0.72,
              useNativeDriver: true,
            }))
          );
          entrance.start();
        })
        .catch(() => {
          if (active) {
            entryAnimations.forEach(value => value.setValue(1));
          }
        });

      return () => {
        active = false;
        entrance?.stop();
      };
    }, [entryAnimations])
  );

  const renderEntry = useCallback((index: number, content: React.ReactNode) => {
    const progress = entryAnimations[index];
    return (
      <Animated.View
        style={{
          opacity: progress.interpolate({
            inputRange: [0, 0.35, 1],
            outputRange: [0, 1, 1],
            extrapolate: 'clamp',
          }),
          transform: [
            {
              translateY: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [22, 0],
              }),
            },
            {
              scale: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.96, 1],
              }),
            },
          ],
        }}
      >
        {content}
      </Animated.View>
    );
  }, [entryAnimations]);

  useEffect(() => {
    if (!isAndroidSheet) {
      return;
    }

    androidDismissedRef.current = false;
    androidBackdropOpacity.setValue(0);
    androidSheetTranslateY.setValue(Dimensions.get('window').height);

    Animated.parallel([
      Animated.timing(androidBackdropOpacity, {
        toValue: 1,
        duration: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(androidSheetTranslateY, {
        toValue: 0,
        duration: 280,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [androidBackdropOpacity, androidSheetTranslateY, isAndroidSheet]);

  const dismissAndroidRoute = useCallback(() => {
    if (!isAndroidSheet) {
      navigation.goBack();
      return;
    }

    if (androidDismissedRef.current) {
      return;
    }

    androidDismissedRef.current = true;

    Animated.parallel([
      Animated.timing(androidBackdropOpacity, {
        toValue: 0,
        duration: 140,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(androidSheetTranslateY, {
        toValue: Dimensions.get('window').height,
        duration: 220,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start(() => {
      navigation.goBack();
    });
  }, [androidBackdropOpacity, androidSheetTranslateY, isAndroidSheet, navigation]);

  // POST-LAUNCH: Family subscription hook
  // const {
  //   familyGroup,
  //   createFamilyGroup,
  // } = useFamilySubscription();
  // TODO: Add updateProfile and updatePreferences to IndustryStandardAuthContext
  // Form states
  const [profileForm, setProfileForm] = useState({
    firstName: (user as any)?.firstName || savedProfile?.first_name || '',
    lastName: (user as any)?.lastName || savedProfile?.last_name || '',
    birthDate: savedProfile?.birth_date || '',
  });

  // Notification preferences from the notification management service
  const [notificationPrefs, setNotificationPrefs] = useState<NotificationPreferences | null>(null);

  // Optimistic toggle update for notification preferences
  const updatePref = useCallback(
    async (key: keyof NotificationPreferences, value: boolean) => {
      try { triggerSelectionHaptic(); } catch {}
      if (!notificationPrefs || !user?.id) {

        return;
      }
      const updated = { ...notificationPrefs, [key]: value } as NotificationPreferences;
      // Optimistic UI update
      setNotificationPrefs(updated);
      const ok = await notificationManagementService.updateNotificationPreferences(updated);
      if (!ok) {
        // Revert on failure
        setNotificationPrefs({ ...notificationPrefs });
        Alert.alert('Update failed', 'Unable to save notification preference. Please try again.');
      }
    },
    [notificationPrefs, user?.id]
  );


  // Local state for instant avatar display
  const [localAvatarUrl, setLocalAvatarUrl] = useState<string | null>(null);
  const [modalImageLoadFailed, setModalImageLoadFailed] = useState(false);

  // Use custom avatar URL from user profile if available, but only allow local file URIs
  const avatarUrl = (user as any)?.user_metadata?.avatar_url;
  const safeAvatarUrl = avatarUrl && avatarUrl.startsWith('file://') ? avatarUrl : null;

  // Use local avatar URL if available (instant), otherwise fall back to auth metadata
  const displayAvatarUrl = localAvatarUrl || safeAvatarUrl;

  // Reset modal image load state when avatar URL changes
  useEffect(() => {
    setModalImageLoadFailed(false);
  }, [displayAvatarUrl]);

    const initialLetter = useMemo(() => {
    const first = (profileForm as any)?.firstName || savedProfile?.first_name || '';
    const last = (profileForm as any)?.lastName || savedProfile?.last_name || '';
    const fallback = savedProfile?.full_name || (user as any)?.email || 'U';
    const name = [first, last].filter(Boolean).join(' ') || fallback;
    return String(name).trim().charAt(0).toUpperCase();
  }, [profileForm, savedProfile?.first_name, savedProfile?.full_name, savedProfile?.last_name, user]);
  const [refreshing, setRefreshing] = useState(false);

  // Modal states
  const [editProfileModal, setEditProfileModal] = useState(false);
  const [deleteAccountModal, setDeleteAccountModal] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [showInlineYearPicker, setShowInlineYearPicker] = useState(false);
  const [systemPermissionsModal, setSystemPermissionsModal] = useState(false);
  const [tempBirthDate, setTempBirthDate] = useState<Date>(() => {
    const birthDateStr = savedProfile?.birth_date || (profileForm as any)?.birthDate;
    if (birthDateStr) {
      const date = new Date(birthDateStr);
      if (!isNaN(date.getTime())) {
        return date;
      }
    }
    // Default to 25 years ago
    const defaultDate = new Date();
    defaultDate.setFullYear(defaultDate.getFullYear() - 25);
    return defaultDate;
  });

  const handleConfirmDeleteAccount = useCallback(async () => {
    Logger.debug('[UserProfileScreen] Delete account initiated', {
      component: 'UserProfileScreen',
      hasUser: !!user,
      userId: user?.id,
    });

    try {
      try { triggerLightHaptic(); } catch {}

      if (!user?.id) {
        Logger.error('[UserProfileScreen] No user ID found', undefined, {
          component: 'UserProfileScreen',
        });
        Alert.alert('Authentication Error', 'Please sign in to continue.');
        return;
      }

      Logger.debug('[UserProfileScreen] Starting account deletion process', {
        component: 'UserProfileScreen',
        userId: user.id,
      });

      // Show detailed confirmation alert
      Alert.alert(
        'Delete Account',
        'This will start the account deletion process. Your account will be permanently deleted after a 30-day grace period. You can cancel anytime during this period.\n\nThis action cannot be undone.',
        [
          {
            text: 'Cancel',
            style: 'cancel',
          },
          {
            text: 'Start Deletion',
            style: 'destructive',
            onPress: async () => {
              Logger.debug('[UserProfileScreen] User confirmed deletion', {
                component: 'UserProfileScreen',
              });
              setIsDeletingAccount(true);
              try {
                // Use the enterprise-grade deletion service
                const result = await accountDeletionService.initiateAccountDeletion({
                  userId: user.id,
                  birthYear: '', // No longer required
                });

                if (result.success) {
                  Logger.info('[UserProfileScreen] Account deletion initiated successfully', {
                    component: 'UserProfileScreen',
                    deletionId: result.deletionId,
                    gracePeriodEnds: result.gracePeriodEnds,
                  });

                  // Close modals and reset state
                  setDeleteAccountModal(false);
                  setEditProfileModal(false);
                  setIsDeletingAccount(false);

                  // Show detailed success message
                  Alert.alert(
                    'Deletion Started',
                    result.message || 'Your account will be permanently deleted after 30 days. You can contact support anytime to cancel this process.',
                    [
                      {
                        text: 'I Understand',
                        onPress: async () => {
                          // Sign out the user after they acknowledge
                          await signOut();
                        },
                      },
                    ]
                  );
                } else {
                  throw new Error(result.message || 'Failed to initiate account deletion');
                }
              } catch (e: any) {
                Logger.error('Error initiating account deletion', e as Error, {
                  component: 'UserProfileScreen',
                  error: e.message,
                });

                let errorMessage = 'Unable to delete your account at this time. Please try again or contact support.';
                if (e.message?.includes('already in progress')) {
                  errorMessage = 'Account deletion is already in progress. Please contact support if you want to cancel.';
                }

                Alert.alert(
                  'Deletion Failed',
                  errorMessage,
                  [
                    {
                      text: 'OK',
                    },
                  ]
                );
              } finally {
                setIsDeletingAccount(false);
              }
            },
          },
        ]
      );
    } catch (error) {
      Logger.error('Unexpected error in handleConfirmDeleteAccount', error as Error, {
        component: 'UserProfileScreen',
      });
      setIsDeletingAccount(false);
    }
  }, [user, signOut]);

  const loadNotificationPreferences = useCallback(async () => {
    if (!user?.id) {return;}

    try {

      let prefs = await notificationManagementService.getNotificationPreferences(user.id);

      // If no preferences exist, create defaults
      if (!prefs) {

        const defaultPrefs = {
          user_id: user.id,
          playbook_steps: false,
          streak_alerts: false,
          prayer_request_alerts: false,
          prayer_requests: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };

        const success = await notificationManagementService.updateNotificationPreferences(defaultPrefs);
        if (success) {
          prefs = defaultPrefs;
        }
      }

      setNotificationPrefs(prefs);
    } catch (_error) {
      Logger.error('Error loading notification preferences', _error as Error, {
      component: 'UserProfileScreen',
    });
      // Set minimal defaults on error
      setNotificationPrefs({
        user_id: user.id,
        playbook_steps: false,
        prayer_request_alerts: false,
        prayer_requests: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
  }, [user?.id]);

  const loadProfileData = useCallback(async () => {
    if (!user?.id) {return;}
    await loadNotificationPreferences();
  }, [user?.id, loadNotificationPreferences]);

  // Personalization toggles
  const [hapticsEnabled, setHapticsEnabled] = useState(true);
  const [soundsEnabled, setSoundsEnabled] = useState(true);
  const [showTabLabelsEnabled, setShowTabLabelsEnabled] = useState(true);
  const [isSavingCalendarAutoSync, setIsSavingCalendarAutoSync] = useState(false);
  const [settingsModal, setSettingsModal] = useState(false);
  const [noteBlocksModal, setNoteBlocksModal] = useState(false);
  const favoriteOrderLayoutsRef = useRef(
    new Map<string, {y: number; height: number}>(),
  );
  const [favoriteOrderDragPreview, setFavoriteOrderDragPreview] = useState<{
    blockId: string;
    fromIndex: number;
    targetIndex: number;
    blockHeight: number;
  } | null>(null);
  useEffect(() => {
    if (!noteBlocksModal) {
      setFavoriteOrderDragPreview(null);
      favoriteOrderLayoutsRef.current.clear();
    }
  }, [noteBlocksModal]);
  const [weekStartModal, setWeekStartModal] = useState(false);
  const [weekStartDraft, setWeekStartDraft] = useState<UserPreferences['weekStart']>('monday');
  // Bible Version modal and draft

  const [bibleVersionModal, setBibleVersionModal] = useState(false);
  const [bibleVersionDraft, setBibleVersionDraft] = useState<string>('NASB');
  const [isSavingBibleVersion, setIsSavingBibleVersion] = useState(false);
  // Appearance modal and drafts
  const [appearanceModal, setAppearanceModal] = useState(false);
  const [themeDraft, setThemeDraft] = useState<'default'>('default');
  const [fontDraft, setFontDraft] = useState<UserPreferences['font']>('lexend');
  // Report Issue modal
  const [reportBugModal, setReportBugModal] = useState(false);
  const [bugReportText, setBugReportText] = useState('');

  // Feature request modal
  const [featureModal, setFeatureModal] = useState(false);
  const [featureText, setFeatureText] = useState('');
  const [featureCategory, setFeatureCategory] = useState<string>('UI/UX');

  // User preferences state
  const [preferences, setPreferences] = useState<UserPreferences>({
    notifications: {
      prayerReminders: true,
      journalPrompts: true,
      playbookUpdates: true,
      achievements: true,
      weeklyReports: true,
      pushEnabled: true,
      emailEnabled: true,
      reminderTime: '08:00',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    theme: 'default',
    font: 'lexend',
    fontSize: 'medium',
    colorScheme: 'default',
    weekStart: 'monday',
    calendar: {
      autoSync: false,
    },
    privacy: {
      profileVisibility: 'public',
      shareProgress: true,
      shareJournal: false,
    },
    content: {
      language: 'en',
      bibleVersion: 'NASB',
      autoPlayAudio: false,
      downloadForOffline: false,
      showVerseOfDay: true,
    },
  });

  useEffect(() => {
    if (savedPreferences) {setPreferences(prev => ({ ...prev, ...savedPreferences }));}
  }, [savedPreferences]);

  // Load persisted experience preferences on mount (defaults are ON)
  useEffect(() => {
    let mounted = true;
    (async () => {
      await experiencePreferences.loadOnce();
      if (!mounted) {return;}
      setHapticsEnabled(experiencePreferences.hapticsEnabled);
      setSoundsEnabled(experiencePreferences.soundsEnabled);
      setShowTabLabelsEnabled(experiencePreferences.showTabLabelsEnabled);
      if (experiencePreferences.soundsEnabled) {
        initSound();
      } else {
        releaseSound();
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Toggle handlers that persist to centralized store
  const onToggleHaptics = async (value: boolean) => {
    setHapticsEnabled(value);
    await experiencePreferences.setHapticsEnabled(value);
  };

  const onToggleSounds = async (value: boolean) => {
    setSoundsEnabled(value);
    await experiencePreferences.setSoundsEnabled(value);
    if (value) {
      initSound();
    } else {
      releaseSound();
    }
  };

  const onToggleShowTabLabels = async (value: boolean) => {
    setShowTabLabelsEnabled(value);
    await experiencePreferences.setShowTabLabelsEnabled(value);
  };

  const handleSubmitBug = async () => {
    const text = bugReportText.trim();
    if (!text) {
      Alert.alert('Add a brief description', 'Please describe the issue before submitting.');
      return;
    }
    try {
      await reportBug({
        user_id: user?.id ?? null,
        message: text,
        platform: Platform.OS,
        os_version: String(Platform.Version),
        screen: 'UserProfileScreen',
        app_version: null,
        extra: { timestamp: new Date().toISOString() },
      });
      setReportBugModal(false);
      setBugReportText('');
      try { triggerSuccessHaptic(); } catch {}
      Alert.alert('Thanks!', 'Your bug report was sent successfully.');
    } catch (_error) {
      const errorMessage = _error instanceof Error ? _error.message : 'Failed to submit bug report. Please try again later.';

      Logger.error('[ReportBug] Failed to submit bug report', _error as Error, {
        component: 'UserProfileScreen',
      });

      Alert.alert('Error', errorMessage);
    }
  };


  const openExternalLink = useCallback(async (url: string) => {
    try { triggerLightHaptic(); } catch {}

    try {
      if (Platform.OS === 'android' && /^https?:\/\//i.test(url)) {
        await Linking.openURL(url);
        return;
      }

      const supported = await Linking.canOpenURL(url);
      if (!supported) {
        Alert.alert('Unable to open link', 'Please try again later.');
        return;
      }

      await Linking.openURL(url);
    } catch (_error) {
      Logger.error('Failed to open external link', _error as Error, {
        component: 'UserProfileScreen',
        url,
      });
      Alert.alert('Unable to open link', 'Please try again later.');
    }
  }, []);

  // Explicit review taps should open a visible store page; in-app prompts can be
  // silently suppressed by the OS and feel like a broken button here.
  const handleLeaveReview = async () => {
    try {
      const didOpen = await openStoreReview({ triggerSource: 'manual_profile_button' });
      if (!didOpen) {
        Alert.alert('Unable to open review page', 'Please try again later.');
      }
    } catch (error) {
      Logger.error('[UserProfileScreen] Error in handleLeaveReview', error as Error);
      Alert.alert('Unable to open review page', 'Please try again later.');
    }
  };

  // Share app with friends using platform-appropriate store link (with fallback)
  const handleShareApp = async () => {
    try {
      const iosUrl = APPLE_APP_ID ? `https://apps.apple.com/app/id${APPLE_APP_ID}` : 'https://sifia.app';
      const androidUrl = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;
      const url = Platform.OS === 'ios' ? iosUrl : androidUrl;
      const message = `I've been using siFia to reflect, pray, and process real-life moments. Try it here: ${url}`;

      await Share.share(
        Platform.select({
          ios: { url, message, title: 'Try siFia', subject: 'Try siFia' },
          android: { message, title: 'Try siFia' },
          default: { message, title: 'Try siFia' },
        }) as any
      );
    } catch (e) {
      Alert.alert('Share failed', 'Unable to open share sheet right now. Please try again later.');
    }
  };

  const handleEditAvatar = async () => {
    try {
      try { triggerLightHaptic(); } catch {}

      if (!user) {
        Alert.alert('Not signed in', 'Please sign in to update your profile photo.');
        return;
      }

      const picked = await pickImageLocal();

      if (!picked) {return;} // user cancelled

      const uploadedAvatarUrl = await uploadAvatar(user, picked);

      // Set local avatar immediately for instant display
      setLocalAvatarUrl(uploadedAvatarUrl);

      // Update auth metadata in background (non-blocking)
      updateProfile({ avatar_url: uploadedAvatarUrl }).then(_result => {
        /* Background update completed */
        // Clear local state once auth is updated
        setLocalAvatarUrl(null);
      }).catch(_error => {
        /* Handle background update error silently */
      });
    } catch (e: any) {
      const msg = e?.message || 'Unknown error';
      Logger.error('[Avatar] Error', e as Error, {
        component: 'UserProfileScreen',
      });
      if (msg.includes('image-picker')) {
        Alert.alert(
          'Image Picker Missing',
          'Please install react-native-image-picker to enable selecting a photo.'
        );
      } else {
        Alert.alert('Avatar Update Failed', msg);
      }
    }
  };

  const handleSaveAppearance = async () => {
    try {
      const updatedPreferences = {
        ...preferences,
        theme: themeDraft as any,
        font: fontDraft as any,
      };
      const result = await updatePreferences(updatedPreferences);
      if (result.success) {
        setPreferences(updatedPreferences);
        setAppearanceModal(false);
      } else {
        Alert.alert('Error', result.error?.message || 'Failed to update appearance');
      }
    } catch (_error) {
      Alert.alert('Error', 'Failed to update appearance');
    }
  };

  const handleSubmitFeature = async () => {
    const text = featureText.trim();
    if (!text) {
      Alert.alert('Add a brief description', 'Please describe the feature before submitting.');
      return;
    }
    try {
      await reportFeature({
        user_id: user?.id ?? null,
        message: text,
        category: featureCategory,
        platform: Platform.OS,
        os_version: String(Platform.Version),
        screen: 'UserProfileScreen',
        app_version: null,
        extra: { timestamp: new Date().toISOString() },
      });
      setFeatureModal(false);
      setFeatureText('');
      try { triggerSuccessHaptic(); } catch {}
      Alert.alert('Thanks!', 'Your feature suggestion was sent successfully.');
    } catch (_error) {
      const errorMessage = _error instanceof Error ? _error.message : 'Failed to submit feature suggestion. Please try again later.';

      Logger.error('[FeatureRequest] Failed to submit', _error as Error, {
        component: 'UserProfileScreen',
      });

      Alert.alert('Error', errorMessage);
    }
  };

  const FEATURE_CATEGORIES = ['UI/UX','New Content','Performance','Notifications','Integrations','Accessibility','Other'];

  const renderFeatureModal = () => (
    <PlatformPageSheetModal
      visible={featureModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setFeatureModal(false)}
    >
      <SafeAreaView edges={['top','bottom']} style={styles.modalContainer}>
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={() => { try { triggerLightHaptic(); } catch {} setFeatureModal(false); }}>
            <Text style={[styles.cancelText, font]}>Cancel</Text>
          </TouchableOpacity>
          <Text style={[styles.modalTitle, font]}>Suggest a Feature</Text>
          <TouchableOpacity onPress={() => { try { triggerSuccessHaptic(); } catch {} handleSubmitFeature(); }}>
            <Text style={[styles.saveText, font]}>Submit</Text>
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.modalContent} showsVerticalScrollIndicator={false}>
          <Text style={[styles.sectionLabel, font]}>Category</Text>
          <View style={styles.settingChipsRow}>
            {FEATURE_CATEGORIES.map(cat => {
              const active = featureCategory === cat;
              return (
                <TouchableOpacity
                  key={cat}
                  onPress={() => { try { triggerLightHaptic(); } catch {} setFeatureCategory(cat); }}
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive, font]}>{cat}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={styles.spacer} />
          <TextInput
            style={[styles.bugInput, font]}
            placeholder="Describe the feature you'd like to see..."
            placeholderTextColor={theme.colors.placeholderText}
            multiline
            value={featureText}
            onChangeText={setFeatureText}
            textAlignVertical="top"
          />
          <Text style={[styles.bugHint, font]}>Picking a category helps us triage suggestions faster.</Text>
        </ScrollView>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  const renderAppearanceModal = () => (
    <PlatformPageSheetModal
      visible={appearanceModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setAppearanceModal(false)}
    >
      <SafeAreaView edges={['top','bottom']} style={styles.modalContainer}>
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={() => { try { triggerLightHaptic(); } catch {} setAppearanceModal(false); }}>
            <Text style={[styles.cancelText, font]}>Cancel</Text>
          </TouchableOpacity>
          <Text style={[styles.modalTitle, font]}>Appearance</Text>
          <TouchableOpacity onPress={() => { try { triggerSuccessHaptic(); } catch {} handleSaveAppearance(); }}>
            <Text style={[styles.saveText, font]}>Save</Text>
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.modalContent} showsVerticalScrollIndicator={false}>
          <Text style={[styles.settingDescription, font]}>
            Choose your preferred theme and font. Changes will apply when you tap Save.
          </Text>

          <View style={styles.settingItemColumn}>
            <Text style={[styles.settingLabel, font]}>Theme</Text>
            <View style={styles.settingChipsRow}>
              {(
                [
                  { key: 'default', label: 'Default', description: 'Original brand colors' },
                ] as const
              ).map((opt) => {
                const active = themeDraft === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    style={[styles.chip, active && styles.chipActive]}
                    onPress={() => { try { triggerLightHaptic(); } catch {} setThemeDraft(opt.key); }}
                    accessibilityRole="button"
                    accessibilityLabel={`Set theme to ${opt.label}`}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive, font]}>{opt.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={[styles.fontNote, font]}>More themes coming soon! We're preparing a fresh theming system.</Text>
          </View>

          <View style={styles.settingItemColumn}>
            <Text style={[styles.settingLabel, font]}>Font</Text>
            <View style={styles.settingChipsRow}>
              {(
                [
                  { key: 'lexend', label: 'Lexend', description: 'Dyslexia-friendly' },
                  { key: 'poppins', label: 'Poppins', description: 'Modern & clean' },
                  { key: 'nunito', label: 'Nunito Sans', description: 'Friendly & readable' },
                  { key: 'lora', label: 'Lora', description: 'Elegant serif' },
                ] as const
              ).map((fontOption) => {
                const active = fontDraft === fontOption.key;
                return (
                  <TouchableOpacity
                    key={fontOption.key}
                    style={[styles.chip, active && styles.chipActive]}
                    onPress={() => { try { triggerLightHaptic(); } catch {} setFontDraft(fontOption.key); }}
                    accessibilityRole="button"
                    accessibilityLabel={`Set font to ${fontOption.label}`}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive, font]}>{fontOption.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={[styles.fontNote, font]}>Lexend font is specially designed to improve reading proficiency</Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  const renderReportBugModal = () => (
    <PlatformPageSheetModal
      visible={reportBugModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setReportBugModal(false)}
    >
      <SafeAreaView edges={['top','bottom']} style={styles.modalContainer}>
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={() => { try { triggerLightHaptic(); } catch {} setReportBugModal(false); }}>
            <Text style={[styles.cancelText, font]}>Cancel</Text>
          </TouchableOpacity>
          <Text style={[styles.modalTitle, font]}>Report a Bug</Text>
          <TouchableOpacity onPress={() => { try { triggerSuccessHaptic(); } catch {} handleSubmitBug(); }}>
            <Text style={[styles.saveText, font]}>Submit</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.modalContent}>
          <TextInput
            style={[styles.bugInput, font]}
            placeholder="Please report your issue..."
            placeholderTextColor={theme.colors.placeholderText}
            multiline
            value={bugReportText}
            onChangeText={setBugReportText}
            textAlignVertical="top"
            autoFocus
          />
          <Text style={[styles.bugHint, font]}>We'll take your reported issues into account to improve siFia.</Text>
        </View>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  // Reload preferences whenever the settings modal opens
  useEffect(() => {
    if (settingsModal && user?.id) {
      loadNotificationPreferences();
    }
  }, [settingsModal, user?.id, loadNotificationPreferences]);


  useEffect(() => {
    loadProfileData();
  }, [loadProfileData]);

  // Sync profile form with user data
  useEffect(() => {
    if (savedProfile) {
      const meta = savedProfile;
      const uFirst = (user as any)?.firstName || meta.first_name || '';
      const uLast = (user as any)?.lastName || meta.last_name || '';
      // Fallback: derive from full_name if first/last missing
      let firstName = uFirst;
      let lastName = uLast;
      if ((!firstName || !lastName) && meta.full_name) {
        const parts = String(meta.full_name).trim().split(/\s+/);
        firstName = firstName || parts[0] || '';
        lastName = lastName || (parts.slice(1).join(' ') || '');
      }
      setProfileForm(prev => ({ ...prev, firstName, lastName, birthDate: meta.birth_date || '' }));

      // Load preferences from user metadata if available
      const userPreferences = (user as any)?.user_metadata?.preferences;
      if (userPreferences) {
        setPreferences(prev => ({ ...prev, ...userPreferences }));
      }
    }
  }, [user, savedProfile]);

  // Live theme and font switching
  useEffect(() => {
    // Apply theme and font changes immediately when preferences change
    if (preferences.theme || preferences.font) {
      // The ThemeContext automatically picks up changes from user metadata
      // So we just need to update the user metadata when preferences change

    }
  }, [preferences.theme, preferences.font]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadProfileData();
    setRefreshing(false);
  };

  const handleUpdateProfile = async () => {
    try {
      const first = (profileForm as any).firstName?.trim() || '';
      const last = (profileForm as any).lastName?.trim() || '';
      const full = [first, last].filter(Boolean).join(' ').trim();
      const birthDateStr = String((profileForm as any).birthDate || '').trim();

      // Validate birth date if provided
      if (birthDateStr) {
        const parsed = new Date(birthDateStr);
        if (isNaN(parsed.getTime())) {
          Alert.alert('Invalid birth date', 'Please select a valid birth date.');
          return;
        }
        const year = parsed.getFullYear();
        const nowYear = new Date().getFullYear();
        if (year < 1900 || year > nowYear) {
          Alert.alert('Invalid birth date', 'Please select a birth date between 1900 and the current year.');
          return;
        }
      }

      const previousFirstName = String(
        savedProfile?.first_name || (user as any)?.firstName || ''
      ).trim();

      // Persist through the shared profile API for local and signed-in use
      const result = await updateProfile({
        full_name: full,
        first_name: first,
        last_name: last,
        // Store full birth date in auth user_metadata for UI reads
        birth_date: birthDateStr,
      });

      if (result?.success === false) {
        throw new Error(result?.error?.message || 'Failed to update profile');
      }

      // Also sync name and birth date to user_profiles for server-side logic (notifications, etc.)
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const accessToken = session?.access_token;
        if (accessToken) {
          await userApi.updateProfile(accessToken, {
            firstName: first || undefined,
            lastName: last || undefined,
            fullName: full || undefined,
            dateOfBirth: birthDateStr || undefined,
          } as any);
        }
      } catch (e) {
        // Non-fatal: log but do not block the user from saving profile
        Logger.warn('[UserProfile] Failed to sync profile data to user_profiles', {
          component: 'UserProfileScreen',
          action: 'sync_profile_data',
          details: e instanceof Error ? e.message : String(e),
        } as any);
      }

      // If the first name changed, rewrite it inside stored playbook content so
      // existing (e.g. completed) playbooks reflect the new name. Older playbooks
      // were generated with the real name baked into the text rather than a
      // dynamic placeholder, so they never updated on their own.
      if (user?.id && previousFirstName && first && previousFirstName !== first) {
        const userId = user.id;
        replaceStoredUserNameInPlaybooks(userId, previousFirstName, first)
          .then(() => {
            queryClient.invalidateQueries({ queryKey: ['playbooks'] });
            queryClient.invalidateQueries({ queryKey: ['playbook'] });
          })
          .catch(() => {});
      }

      // Close modal
      setEditProfileModal(false);
    } catch (error: any) {
      Alert.alert('Error', error?.message || 'Failed to update profile');
    }
  };

  // Save handler for week start (no success alert)
  const handleSaveWeekStart = async () => {
    try {
      const updatedPreferences = { ...preferences, weekStart: weekStartDraft };
      const result = await updatePreferences(updatedPreferences);
      if (result.success) {
        setPreferences(updatedPreferences);
        setWeekStartModal(false);
      } else {
        Alert.alert('Error', result.error?.message || 'Failed to update week start');
      }
    } catch (_error) {
      Alert.alert('Error', 'Failed to update week start');
    }
  };

  // Save handler for Bible Version (no success alert)
  const handleSaveBibleVersion = async () => {
    try {
      setIsSavingBibleVersion(true);

      const updatedPreferences = {
        ...preferences,
        content: { ...preferences.content, bibleVersion: bibleVersionDraft },
      };

      // Add timeout to prevent hanging
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Network timeout')), 5000); // 5 second timeout
      });

      const result = await Promise.race([updatePreferences(updatedPreferences), timeoutPromise]) as any;

      if (result.success) {
        setPreferences(updatedPreferences);
        setBibleVersionModal(false);
        prefetchDashboardScriptures(bibleVersionDraft).catch(() => {});
        // Keep the local startup hint aligned with the canonical preference so
        // the next cold launch hydrates the correct translation before Today.
        getJournalOnboardingSetup()
          .then(setup => saveJournalOnboardingSetup({...setup, bibleVersion: bibleVersionDraft}))
          .catch(() => {});
      } else {
        Logger.error('[UserProfile] Failed to save Bible version', result.error as Error, {
        component: 'UserProfileScreen',
        });
        Alert.alert('Error', result.error?.message || 'Failed to update Bible version');
      }
    } catch (_error) {
      Logger.error('[UserProfile] Error saving Bible version', _error as Error, {
        component: 'UserProfileScreen',
      });
      // Show error immediately instead of waiting
      Alert.alert('Error', 'Network error. Please try again.');
    } finally {
      setIsSavingBibleVersion(false);
    }
  };

  const handleToggleCalendarAutoSync = useCallback(async () => {
    if (isSavingCalendarAutoSync) {
      return;
    }

    try {
      try { triggerSelectionHaptic(); } catch {}
      setIsSavingCalendarAutoSync(true);

      const currentValue = preferences.calendar?.autoSync || false;
      const newValue = !currentValue;

      if (newValue) {
        const { requestCalendarPermissions } = await import('../services/calendarSyncService');
        const hasPermission = await requestCalendarPermissions();

        if (!hasPermission) {
          Alert.alert(
            'Calendar Access Required',
            'To sync your time blocks to your calendar, please enable calendar access for siFia.',
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Open Settings',
                onPress: () => {
                  Linking.openSettings();
                },
              },
            ]
          );
          return;
        }
      }

      const updatedPreferences = {
        ...preferences,
        calendar: {
          ...preferences.calendar,
          autoSync: newValue,
        },
      };
      const result = await updatePreferences(updatedPreferences);
      if (result.success) {
        setPreferences(updatedPreferences);
      } else {
        Alert.alert('Error', result.error?.message || 'Failed to update calendar auto-sync');
      }
    } catch (_error) {
      Logger.error('Failed to update calendar auto-sync', _error as Error, {
        component: 'UserProfileScreen',
      });
      Alert.alert('Error', 'Failed to update calendar auto-sync. Please try again.');
    } finally {
      setIsSavingCalendarAutoSync(false);
    }
  }, [
    isSavingCalendarAutoSync,
    preferences,
    updatePreferences,
  ]);

  // Initialize draft when opening the Week Start modal
  useEffect(() => {
    if (weekStartModal) {
      setWeekStartDraft(preferences.weekStart);
    }
  }, [weekStartModal, preferences.weekStart]);

  // Initialize drafts when opening the Appearance modal
  useEffect(() => {
    if (appearanceModal) {
      setThemeDraft(preferences.theme as any);
      setFontDraft(preferences.font as UserPreferences['font']);
    }
  }, [appearanceModal, preferences.theme, preferences.font]);

  // Initialize draft when opening the Bible Version modal
  useEffect(() => {
    if (bibleVersionModal) {
      setBibleVersionDraft(preferences.content?.bibleVersion || 'NASB');
    }
  }, [bibleVersionModal, preferences.content?.bibleVersion]);

  const handleLogout = async () => {
    try {
      try { triggerLightHaptic(); } catch {}

      // Clear local preference state before logout to prevent stale data.
      setNotificationPrefs(null);

      await signOut();

    } catch (_error) {
      Logger.error('❌ Logout failed', _error as Error, {
      component: 'UserProfileScreen',
    });
      Alert.alert('Logout Failed', 'Unable to logout. Please try again.');
    }
  };

  const renderProfileHeader = () => (
    <ProfileHeader
      user={user}
      onEditPress={() => { try { triggerLightHaptic(); } catch {} setEditProfileModal(true); }}
      onEditAvatar={handleEditAvatar}
    />
  );

  // Removed compact stats cards (flame/trophy) per design update

  const renderCommunitySection = () => (
    <View>
      <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>COMMUNITY</Text>
      <View style={styles.menuContainer}>
        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { try { triggerLightHaptic(); } catch {} handleShareApp(); }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="share-social" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Share with Friends</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { try { triggerLightHaptic(); } catch {} handleLeaveReview(); }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="star" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Leave a Review</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { try { triggerLightHaptic(); } catch {} Linking.openURL('https://instagram.com/journalbysifia'); }}
          accessibilityRole="button"
          accessibilityLabel="Open Instagram @journalbysifia"
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="logo-instagram" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Instagram</Text>
          <Text style={[styles.menuValueText, font]}>@journalbysifia</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { try { triggerLightHaptic(); } catch {} Linking.openURL('https://www.facebook.com/journalbysifia'); }}
          accessibilityRole="button"
          accessibilityLabel="Open Facebook page journalbysifia"
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="logo-facebook" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Facebook</Text>
          <Text style={[styles.menuValueText, font]}>@journalbysifia</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { try { triggerLightHaptic(); } catch {} Linking.openURL('https://threads.net/@journalbysifia'); }}
          accessibilityRole="button"
          accessibilityLabel="Open Threads @journalbysifia"
        >
          <View style={styles.menuIconBox}>
            <Text style={styles.twitterIconText}>@</Text>
          </View>
          <Text style={[styles.menuText, font]}>Threads</Text>
          <Text style={[styles.menuValueText, font]}>@journalbysifia</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { try { triggerLightHaptic(); } catch {} Linking.openURL('https://www.youtube.com/@journalbysifia'); }}
          accessibilityRole="button"
          accessibilityLabel="Open YouTube channel @journalbysifia"
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="logo-youtube" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>YouTube</Text>
          <Text style={[styles.menuValueText, font]}>@journalbysifia</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderLegalPrivacySection = () => (
    <View>
      <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>LEGAL & PRIVACY</Text>
      <View style={styles.menuContainer}>
        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { openExternalLink('https://sifia.app/legal/terms'); }}
          accessibilityLabel="Open Terms of Service"
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="document-text" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Terms of Service</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { openExternalLink('https://sifia.app/legal/privacy'); }}
          accessibilityLabel="Open Privacy Policy"
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="lock-closed" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Privacy Policy</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderHelpSupportSection = () => (
    <View>
      <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>HELP & SUPPORT</Text>
      <View style={styles.menuContainer}>
        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => {
            try { triggerLightHaptic(); } catch {}
            navigateFromRoot(navigation, 'JournalOnboarding', { mode: 'replay' });
          }}
          accessibilityLabel="Open Onboarding"
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="compass" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Onboarding</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { openExternalLink('https://sifia.app/#faq'); }}
          accessibilityLabel="Open Frequently Asked Questions"
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="help-circle" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>FAQ</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { try { triggerLightHaptic(); } catch {} setFeatureModal(true); }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="bulb" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Suggest a Feature</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => { try { triggerLightHaptic(); } catch {} setReportBugModal(true); }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="bug" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Report a Bug</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderAppBehaviorSection = () => (
    <View>
      <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>PERMISSIONS</Text>
      <View style={styles.menuContainer}>
        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => {
            try { triggerLightHaptic(); } catch {}
            setSettingsModal(true);
          }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="notifications" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Notifications</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <View style={[styles.menuItem, styles.menuItemSpaced]}>
          <View style={styles.menuIconBox}>
            <Ionicons name="calendar-outline" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Auto-sync to Calendar</Text>
          <Switch
            value={preferences.calendar?.autoSync || false}
            onValueChange={handleToggleCalendarAutoSync}
            disabled={isSavingCalendarAutoSync}
            trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
            thumbColor={Colors.hopeWhite}
          />
        </View>

        <TouchableOpacity
          style={styles.menuItem}
          onPress={() => {
            try { triggerLightHaptic(); } catch {}
            setSystemPermissionsModal(true);
          }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="shield-checkmark" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>System Permissions</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderJournalCloudSection = () => (
    <View>
      <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>ACCOUNT & DATA</Text>
      {LocalBackup && <View style={styles.menuContainer}><LocalBackup /><LocalBackupReminderPreference /></View>}
      <View style={styles.menuContainer}>
        <TouchableOpacity
          style={[styles.menuItem, styles.menuItemSpaced]}
          onPress={() => {
            try { triggerLightHaptic(); } catch {}
            navigateFromRoot(navigation, 'JournalCloud');
          }}
          accessibilityRole="button"
          accessibilityLabel={cloudRow.title} accessibilityHint={cloudRow.subtitle}>
          <View style={styles.menuIconBox}>
            <Ionicons name="cloud-outline" size={18} color={Colors.sage} />
          </View>
          <View style={styles.featureMenuCopy}>
            <Text style={[styles.featureMenuTitle, font]}>{cloudRow.title}</Text>
            <Text style={[styles.featureMenuSubtitle, font]}>
              {cloudRow.subtitle}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderMenuOptions = () => (
    <View>
      <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>PERSONALIZATION</Text>
      <View style={styles.menuContainer}>
        <TouchableOpacity
          style={[styles.menuItem, styles.menuItemSpaced]}
          onPress={() => { try { triggerLightHaptic(); } catch {} setBibleVersionModal(true); }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="book" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Bible Version</Text>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.menuItem, styles.menuItemSpaced]}
          onPress={() => { try { triggerLightHaptic(); } catch {} setWeekStartModal(true); }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="calendar" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Week Start</Text>
          <Ionicons name="chevron-forward" size={20} color={'rgba(255,255,255,0.85)'} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.menuItem, styles.menuItemSpaced]}
          onPress={() => { try { triggerLightHaptic(); } catch {} setAppearanceModal(true); }}
        >
          <View style={styles.menuIconBox}>
            <Ionicons name="color-palette" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Appearance</Text>
          <Ionicons name="chevron-forward" size={20} color={'rgba(255,255,255,0.85)'} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.menuItem, styles.menuItemSpaced]}
          onPress={() => {
            try { triggerLightHaptic(); } catch {}
            setNoteBlocksModal(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="Customize note blocks">
          <View style={styles.menuIconBox}>
            <Ionicons name="grid" size={18} color={Colors.sage} />
          </View>
          <View style={styles.featureMenuCopy}>
            <Text style={[styles.featureMenuTitle, font]}>Note Blocks</Text>
            <Text style={[styles.featureMenuSubtitle, font]}>
              Choose visible formats and favorites
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>

        <View style={[styles.menuItem, styles.menuItemSpaced]}>
          <View style={styles.menuIconBox}>
            <Ionicons name="pulse" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Haptics</Text>
          <Switch
            value={hapticsEnabled}
            onValueChange={value => {
              try { triggerSelectionHaptic(); } catch {}
              onToggleHaptics(value);
            }}
            trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
            thumbColor={Colors.hopeWhite}
          />
        </View>

        <View style={[styles.menuItem, styles.menuItemSpaced]}>
          <View style={styles.menuIconBox}>
            <Ionicons name="volume-high" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Sounds</Text>
          <Switch
            value={soundsEnabled}
            onValueChange={value => {
              try { triggerSelectionHaptic(); } catch {}
              onToggleSounds(value);
            }}
            trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
            thumbColor={Colors.hopeWhite}
          />
        </View>

        <View style={[styles.menuItem, styles.menuItemSpaced]}>
          <View style={styles.menuIconBox}>
            <Ionicons name="albums" size={18} color={Colors.sage} />
          </View>
          <Text style={[styles.menuText, font]}>Show Tab Labels</Text>
          <Switch
            value={showTabLabelsEnabled}
            onValueChange={value => {
              try { triggerSelectionHaptic(); } catch {}
              onToggleShowTabLabels(value);
            }}
            trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
            thumbColor={Colors.hopeWhite}
          />
        </View>
      </View>
    </View>
  );

  const renderReflectionSection = () => (
    <View>
      <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>REFLECTION</Text>
      <View style={styles.menuContainer}>
        <TouchableOpacity
          style={[styles.menuItem, styles.menuItemSpaced]}
          onPress={() => {
            try { triggerLightHaptic(); } catch {}
            navigation.navigate('Journal', {
              screen: 'PastReviews',
              params: isMoreTab ? {returnTo: 'More'} : undefined,
            });
          }}
          accessibilityLabel="Open Reviews">
          <View style={styles.menuIconBox}><Ionicons name="time" size={18} color={Colors.sage} /></View>
          <View style={styles.featureMenuCopy}>
            <Text style={[styles.featureMenuTitle, font]}>Reviews</Text>
            <Text style={[styles.featureMenuSubtitle, font]}>Look back. Look forward.</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderGospelSection = () => (
    <View>
      <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>GOSPEL</Text>
      <View style={styles.menuContainer}>
        <TouchableOpacity
          style={[styles.menuItem, styles.menuItemSpaced]}
          onPress={() => {
            try { triggerLightHaptic(); } catch {}
            navigation.navigate('Gospel', isMoreTab ? {returnTo: 'More'} : undefined);
          }}
          accessibilityRole="button"
          accessibilityLabel="Open Gospel">
          <View style={styles.menuIconBox}>
            <Ionicons name="sparkles" size={18} color={Colors.sage} />
          </View>
          <View style={styles.featureMenuCopy}>
            <Text style={[styles.featureMenuTitle, font]}>Gospel</Text>
            <Text style={[styles.featureMenuSubtitle, font]}>Know it · Share it · Walk with others</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.menuItem, styles.menuItemSpaced]}
          onPress={() => {
            try { triggerLightHaptic(); } catch {}
            navigation.navigate('ForMeDay', {
              mode: 'settings',
              ...(isMoreTab ? {returnTo: 'More'} : {}),
            });
          }}
          accessibilityRole="button"
          accessibilityLabel={`Open ${newLifeDayCopy.title}`}>
          <View style={styles.menuIconBox}>
            <Ionicons name="gift" size={18} color={Colors.sage} />
          </View>
          <View style={styles.featureMenuCopy}>
            <Text style={[styles.featureMenuTitle, font]}>{newLifeDayCopy.title}</Text>
            <Text style={[styles.featureMenuSubtitle, font]}>{newLifeDayCopy.subtitle}</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
        </TouchableOpacity>
      </View>
    </View>
  );

  // POST-LAUNCH: Family Management Section - Removed for MVP launch
  // Function preserved in feature/family-subscription branch

  const ADMIN_EMAILS = ['nikki.batanes@sifia.app', 'nikkibatanes@gmail.com', 'bynikkib@gmail.com', 'pzgttqh2gh@privaterelay.appleid.com'];
  const ADMIN_USER_IDS = ['f683eb02-c824-4c24-991c-69b8b5397ca3'];
  const isAdmin = ADMIN_EMAILS.includes((user as any)?.email ?? '') || ADMIN_USER_IDS.includes(user?.id ?? '');

  const renderAdminSection = () => {
    if (!isAdmin) { return null; }
    return (
      <View>
        <Text style={[styles.sectionLabel, styles.sectionLabelRight, font]}>ADMIN</Text>
        <View style={styles.menuContainer}>
          <TouchableOpacity
            style={styles.menuItem}
            onPress={() => {
              try { triggerLightHaptic(); } catch {}
              navigation.navigate('AdminDashboard', isMoreTab ? {returnTo: 'More'} : undefined);
            }}
            accessibilityLabel="Open Admin Dashboard"
          >
            <View style={styles.menuIconBox}>
              <Ionicons name="stats-chart" size={18} color={Colors.sage} />
            </View>
            <Text style={[styles.menuText, font]}>Admin Dashboard</Text>
            <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const renderLogoutSection = () => (
    <View>
      <View style={styles.menuContainer}>
        {user ? (
          <TouchableOpacity
            style={[styles.menuItem, styles.logoutItem]}
            onPress={handleLogout}
          >
            <View style={styles.menuIconBox}>
              <Ionicons name="log-out" size={18} color={Colors.alertCoral} />
            </View>
            <Text style={[styles.menuText, styles.logoutText, font]}>Logout</Text>
            <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={styles.menuItem}
            onPress={() => {
              try { triggerLightHaptic(); } catch {}
              navigateFromRoot(navigation, 'Auth', { screen: 'Login' });
            }}
          >
            <View style={styles.menuIconBox}>
              <Ionicons name="log-in" size={18} color={Colors.sage} />
            </View>
            <Text style={[styles.menuText, font]}>Sign in to siFia</Text>
            <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );

  const renderEditProfileModal = () => (
    <PlatformPageSheetModal
      visible={editProfileModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setEditProfileModal(false)}
    >
      <SafeAreaView
        edges={['top']}
        style={styles.modalContainer}
      >
        <View style={styles.modalHeader}>
          <HeaderBackButton onPress={() => { try { triggerLightHaptic(); } catch {} setEditProfileModal(false); }} />
          <Text style={[styles.modalTitle, font]}>Edit Profile</Text>
          <TouchableOpacity onPress={() => { try { triggerLightHaptic(); } catch {} handleUpdateProfile(); }}>
            <Text style={[styles.saveText, font]}>Save</Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          style={styles.modalContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.modalDescriptionContainer}
        >
          {/* Avatar with edit inside Edit Profile */}
          <View style={styles.modalAvatarSection}>
            <View style={styles.modalAvatarContainer}>
              {displayAvatarUrl && !modalImageLoadFailed ? (
                <Image
                  source={{ uri: displayAvatarUrl }}
                  style={styles.modalAvatar}
                  onError={(_error) => {
                    setModalImageLoadFailed(true);
                  }}
                  onLoad={() => {
                    setModalImageLoadFailed(false);
                  }}
                />
              ) : (
                <View style={[styles.modalAvatar, styles.modalInitialAvatar]}>
                  <Text style={[styles.modalInitialLetter, font]}>{initialLetter}</Text>
                </View>
              )}
              {/* Hidden edit avatar button per user request */}
              {/* <TouchableOpacity
                style={styles.modalEditAvatarButton}
                onPress={handleEditAvatar}
                accessibilityRole="button"
                accessibilityLabel="Change profile photo"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <LuPencil size={16} color={Colors.alertCoral} />
              </TouchableOpacity> */}
            </View>
          </View>

          <View style={styles.inputGroup}>
            <Text style={[styles.sectionLabel, font]}>NAME</Text>
            <View style={styles.nameContainer}>
              <TextInput
                style={[styles.nameField, font]}
                value={(profileForm as any).firstName}
                onChangeText={(text) => setProfileForm({ ...profileForm, firstName: text })}
                placeholder="First name"
                placeholderTextColor={Colors.textGray}
                keyboardAppearance="dark"
              />
              <View style={styles.nameDivider} />
              <TextInput
                style={[styles.nameField, font]}
                value={(profileForm as any).lastName}
                onChangeText={(text) => setProfileForm({ ...profileForm, lastName: text })}
                placeholder="Last name"
                placeholderTextColor={Colors.textGray}
                keyboardAppearance="dark"
              />
            </View>
          </View>

          <View style={styles.inputGroup}>
            <Text style={[styles.sectionLabel, font]}>BIRTH DATE</Text>
            <TouchableOpacity
              style={styles.yearSelector}
              onPress={() => {
                Keyboard.dismiss();
                try { triggerLightHaptic(); } catch {}
                const birthDateStr = savedProfile?.birth_date || (profileForm as any)?.birthDate;
                if (birthDateStr) {
                  const date = new Date(birthDateStr);
                  if (!isNaN(date.getTime())) {
                    setTempBirthDate(date);
                  } else {
                    // Default to 25 years ago
                    const defaultDate = new Date();
                    defaultDate.setFullYear(defaultDate.getFullYear() - 25);
                    setTempBirthDate(defaultDate);
                  }
                } else {
                  // Default to 25 years ago
                  const defaultDate = new Date();
                  defaultDate.setFullYear(defaultDate.getFullYear() - 25);
                  setTempBirthDate(defaultDate);
                }
                setShowInlineYearPicker((prev) => !prev);
              }}
            >
              <Text style={[styles.yearSelectorText, font]}>
                {(profileForm as any).birthDate ? new Date((profileForm as any).birthDate).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : 'Select date'}
              </Text>
              <Ionicons name="chevron-down" size={20} color={Colors.textGray} />
            </TouchableOpacity>
            {showInlineYearPicker && (
              <View style={styles.yearPickerContainer}>
                <DateTimePicker
                  value={tempBirthDate}
                  mode="date"
                  display={Platform.OS === 'ios' ? 'spinner' : 'spinner'}
                  minimumDate={new Date(1900, 0, 1)}
                  maximumDate={new Date(new Date().getFullYear(), 11, 31)}
                  textColor={Colors.hopeWhite}
                  themeVariant="dark"
                  onChange={(_event, selectedDate) => {
                    if (selectedDate) {
                      setTempBirthDate(selectedDate);
                    }
                  }}
                />
                <View style={styles.yearPickerRow}>
                  <TouchableOpacity
                    onPress={() => {
                      try { triggerLightHaptic(); } catch {}
                      setShowInlineYearPicker(false);
                    }}
                    style={styles.yearPickerCancelButton}
                  >
                    <Text style={[styles.cancelButtonText, font]}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => {
                      try { triggerSuccessHaptic(); } catch {}
                      setProfileForm({ ...profileForm, birthDate: tempBirthDate.toISOString().split('T')[0] });
                      setShowInlineYearPicker(false);
                    }}
                    style={styles.yearPickerDoneButton}
                  >
                    <Text style={[styles.doneButtonText, font]}>Done</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>

          {/* Danger zone */}
          <View style={styles.paddingBottom20}>
            <TouchableOpacity
              onPress={() => {
                try { triggerLightHaptic(); } catch {}
                // Close edit profile modal if it's open
                setEditProfileModal(false);
                setDeleteAccountModal(true);
              }}
              activeOpacity={0.7}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={styles.deleteAccountButton}
              accessibilityRole="button"
              accessibilityLabel="Delete account"
            >
              <Ionicons name="trash-outline" size={20} color={Colors.alertCoral} style={styles.deleteAccountIcon} />
              <View style={styles.deleteAccountTextContainer}>
                <Text style={[styles.deleteAccountTitle, font]}>Delete Account</Text>
                <Text style={[styles.deleteAccountDescription, font]}>This will permanently delete your account and data.</Text>
              </View>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  // Delete Account Confirmation Modal
  const renderDeleteAccountModal = () => {
    return (
      <Modal
        visible={deleteAccountModal}
        animationType="fade"
        transparent={false}
        onRequestClose={() => setDeleteAccountModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            {/* Close button - upper right */}
            <TouchableOpacity
              onPress={() => {
                try { triggerLightHaptic(); } catch {}
                setDeleteAccountModal(false);
              }}
              style={styles.modalCloseButton}
              activeOpacity={0.7}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close" size={17} color="rgba(255,255,255,0.65)" />
            </TouchableOpacity>

            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, font]}>Delete Account</Text>
            </View>

            <View style={styles.modalDescriptionContainer}>
              <Text style={[styles.settingDescription, font]}>Are you sure you want to delete your account? This action cannot be undone.</Text>

              {/* Grace period information */}
              <View style={styles.gracePeriodInfo}>
                <Ionicons name="information-circle-outline" size={16} color={Colors.textGray} />
                <Text style={[styles.gracePeriodText, font]}>
                  Your account will be scheduled for deletion after a 30-day grace period. You can cancel anytime during this period by contacting support.
                </Text>
              </View>

              <TouchableOpacity
                onPress={() => {
                  if (isDeletingAccount) {
                    return;
                  }
                  handleConfirmDeleteAccount();
                }}
                disabled={isDeletingAccount}
                style={[
                  styles.deleteButton,
                  isDeletingAccount ? styles.deleteButtonDisabled : styles.deleteButtonEnabled,
                ]}
              >
                <Text style={[styles.deleteButtonText, font]}>{isDeletingAccount ? 'Starting deletion...' : 'Start account deletion'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    );
  };

  // Year Picker Modal no longer used (kept for backward compatibility if needed)
  const renderYearPickerModal = () => null;

  const renderWeekStartModal = () => (
    <PlatformPageSheetModal
      visible={weekStartModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setWeekStartModal(false)}
    >
      <SafeAreaView
        edges={['top', 'bottom']}
        style={styles.modalContainer}
      >
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={() => { try { triggerLightHaptic(); } catch {} setWeekStartModal(false); }}>
            <Text style={[styles.cancelText, font]}>Cancel</Text>
          </TouchableOpacity>
          <Text style={[styles.modalTitle, font]}>Week Start</Text>
          <TouchableOpacity onPress={() => { try { triggerLightHaptic(); } catch {} handleSaveWeekStart(); }}>
            <Text style={[styles.saveText, font]}>Save</Text>
          </TouchableOpacity>
        </View>

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.weekDayContent}>
          <Text style={[styles.weekDayDescription, font]}>
            Choose which day your week starts on. This affects calendar views and weekly reports.
          </Text>

          <View style={styles.weekStartOptions}>
            {[
              { key: 'sunday', label: 'Sunday', description: '' },
              { key: 'monday', label: 'Monday', description: '' },
              { key: 'tuesday', label: 'Tuesday', description: '' },
              { key: 'wednesday', label: 'Wednesday', description: '' },
              { key: 'thursday', label: 'Thursday', description: '' },
              { key: 'friday', label: 'Friday', description: '' },
              { key: 'saturday', label: 'Saturday', description: '' },
            ].map((day) => {
              const isSelected = weekStartDraft === day.key;
              return (
                <TouchableOpacity
                  key={day.key}
                  style={[styles.weekDayOption, isSelected && styles.weekDayOptionSelected]}
                  onPress={() => { try { triggerLightHaptic(); } catch {} setWeekStartDraft(day.key as UserPreferences['weekStart']); }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={`Set week start to ${day.label}`}
                >
                  <View style={styles.weekStartOptionContent}>
                    <Text style={[styles.weekDayLabel, isSelected && styles.weekDayLabelSelected, font]}>
                      {day.label}
                    </Text>
                    {day.description && (
                      <Text style={[styles.weekStartOptionDescription, font]}>
                        {day.description}
                      </Text>
                    )}
                  </View>
                  {isSelected && (
                    <Ionicons name="checkmark" size={20} color={Colors.sage} />
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  const renderBibleVersionModal = () => (
    <PlatformPageSheetModal
      visible={bibleVersionModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setBibleVersionModal(false)}
    >
      <SafeAreaView
        edges={['top','left','right']}
        style={styles.modalContainer}
      >
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={() => { try { triggerLightHaptic(); } catch {} setBibleVersionModal(false); }}>
            <Text style={[styles.cancelText, font]}>Cancel</Text>
          </TouchableOpacity>
          <Text style={[styles.modalTitle, font]}>Bible Version</Text>
          <TouchableOpacity
            onPress={() => { try { triggerLightHaptic(); } catch {} handleSaveBibleVersion(); }}
            disabled={isSavingBibleVersion}
          >
            <Text style={[styles.saveText, font, isSavingBibleVersion && styles.saveTextDisabled]}>
              {isSavingBibleVersion ? 'Saving...' : 'Save'}
            </Text>
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.modalContent} showsVerticalScrollIndicator={false}>
          <Text style={[styles.settingDescription, font]}>
            Choose your preferred Bible translation.
          </Text>

          <View style={styles.weekStartOptions}>
            {(() => {
              const versions = [
                { key: 'NIV', label: 'NIV', description: 'New International Version' },
                { key: 'KJV', label: 'KJV', description: 'King James Version' },
                { key: 'ESV', label: 'ESV', description: 'English Standard Version' },
                { key: 'NLT', label: 'NLT', description: 'New Living Translation' },
                { key: 'NKJV', label: 'NKJV', description: 'New King James Version' },
                { key: 'NASB', label: 'NASB', description: 'New American Standard Bible' },
                { key: 'CSB', label: 'CSB', description: 'Christian Standard Bible' },
                { key: 'AMP', label: 'AMP', description: 'Amplified Bible' },
                { key: 'MSG', label: 'MSG', description: 'The Message' },
              ].sort((a, b) => a.label.localeCompare(b.label));
              return versions.map((ver) => {
                const isSelected = bibleVersionDraft === ver.key;
                return (
                  <TouchableOpacity
                    key={ver.key}
                    style={[styles.weekStartOption, isSelected && styles.weekStartOptionSelected]}
                    onPress={() => { try { triggerLightHaptic(); } catch {} setBibleVersionDraft(ver.key); }}
                    accessibilityRole="button"
                    accessibilityLabel={`Set Bible version to ${ver.label}`}
                  >
                    <View style={styles.weekStartOptionContent}>
                      <Text style={[styles.weekStartOptionLabel, isSelected && styles.weekStartOptionLabelSelected, font]}>
                        {ver.label}
                      </Text>
                      {ver.description && (
                        <Text style={[styles.weekStartOptionDescription, font]}>
                          {ver.description}
                        </Text>
                      )}
                    </View>
                    {isSelected && (
                      <Ionicons name="checkmark" size={20} color={Colors.sage} />
                    )}
                  </TouchableOpacity>
                );
              });
            })()}
          </View>

          {/* Footer spacer to clear the home indicator so last item is fully visible */}
          <View style={{ height: (insets?.bottom || 0) + 8 }} />
        </ScrollView>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  const renderSystemPermissionsModal = () => (
    <PlatformPageSheetModal
      visible={systemPermissionsModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setSystemPermissionsModal(false)}
    >
      <SafeAreaView style={styles.modalContainer}>
        <View style={styles.modalHeader}>
          <TouchableOpacity onPress={() => { try { triggerLightHaptic(); } catch {} setSystemPermissionsModal(false); }}>
            <Text style={[styles.cancelText, font]}>Close</Text>
          </TouchableOpacity>
          <Text style={[styles.modalTitle, font]}>System Permissions</Text>
          <View style={styles.headerSpacer} />
        </View>

        <ScrollView style={styles.modalContent} showsVerticalScrollIndicator={false}>
          <Text style={[styles.settingDescription, font]}>
            Manage the device permissions siFia uses for notifications, calendar sync, and location-based features. Permissions stay managed in your system settings.
          </Text>

          <View style={styles.settingGroup}>
            <TouchableOpacity
              style={styles.settingItem}
              onPress={async () => {
                try { triggerLightHaptic(); } catch {}
                await pushNotificationService.openNotificationSettings();
              }}
            >
              <View style={styles.permissionTextContainer}>
                <Text style={[styles.settingLabel, font]}>Notifications</Text>
                <Text style={[styles.settingHint, font]}>
                  Tap to manage in device settings
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
            </TouchableOpacity>
          </View>

          <View style={styles.settingGroup}>
            <TouchableOpacity
              style={styles.settingItem}
              onPress={async () => {
                try { triggerLightHaptic(); } catch {}
                if (Platform.OS === 'ios') {
                  await Linking.openURL('app-settings:');
                } else {
                  await Linking.openSettings();
                }
              }}
            >
              <View style={styles.permissionTextContainer}>
                <Text style={[styles.settingLabel, font]}>Calendar</Text>
                <Text style={[styles.settingHint, font]}>
                  Tap to manage in device settings
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
            </TouchableOpacity>
          </View>

          <View style={styles.settingGroup}>
            <TouchableOpacity
              style={styles.settingItem}
              onPress={async () => {
                try { triggerLightHaptic(); } catch {}
                if (Platform.OS === 'ios') {
                  await Linking.openURL('app-settings:');
                } else {
                  await Linking.openSettings();
                }
              }}
            >
              <View style={styles.permissionTextContainer}>
                <Text style={[styles.settingLabel, font]}>Location</Text>
                <Text style={[styles.settingHint, font]}>
                  Tap to manage in device settings
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={theme.colors.chevronColor} />
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  const moveFavoriteKind = async (
    kind: SelectableJournalBlockKind,
    direction: -1 | 1,
  ) => {
    const order = [...noteBlockPreferenceSnapshot.favoriteKinds];
    const index = order.indexOf(kind);
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= order.length) {
      return;
    }
    [order[index], order[targetIndex]] = [order[targetIndex], order[index]];
    try { triggerSelectionHaptic(); } catch {}
    await noteBlockPreferences.setFavoriteKinds(order);
  };

  const favoriteOrderItems = noteBlockPreferenceSnapshot.favoriteKinds.map(
    kind => ({id: kind, kind}),
  );

  const handleFavoriteDragStart = (blockId: string) => {
    const fromIndex = favoriteOrderItems.findIndex(item => item.id === blockId);
    const layout = favoriteOrderLayoutsRef.current.get(blockId);
    if (fromIndex < 0 || !layout) {
      return;
    }
    setFavoriteOrderDragPreview({
      blockId,
      fromIndex,
      targetIndex: fromIndex,
      blockHeight: layout.height + FAVORITE_ORDER_GAP,
    });
  };

  const handleFavoriteDragMove = (blockId: string, deltaY: number) => {
    const targetIndex = resolveJournalBlockDropIndex(
      favoriteOrderItems,
      favoriteOrderLayoutsRef.current,
      blockId,
      deltaY,
    );
    setFavoriteOrderDragPreview(current =>
      !current ||
      current.blockId !== blockId ||
      current.targetIndex === targetIndex
        ? current
        : {...current, targetIndex},
    );
  };

  const handleFavoriteDragEnd = (blockId: string, deltaY: number) => {
    const targetIndex = resolveJournalBlockDropIndex(
      favoriteOrderItems,
      favoriteOrderLayoutsRef.current,
      blockId,
      deltaY,
    );
    setFavoriteOrderDragPreview(null);
    const reordered = reorderJournalBlock(
      favoriteOrderItems,
      blockId,
      targetIndex,
    );
    if (reordered === favoriteOrderItems) {
      return;
    }
    try { triggerLightHaptic(); } catch {}
    noteBlockPreferences
      .setFavoriteKinds(reordered.map(item => item.kind))
      .catch(() => undefined);
  };

  const renderNoteBlocksModal = () => (
    <PlatformPageSheetModal
      visible={noteBlocksModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setNoteBlocksModal(false)}>
      <SafeAreaView style={styles.modalContainer}>
        <View style={styles.modalHeader}>
          <HeaderBackButton
            color={Colors.text}
            onPress={() => {
              try { triggerLightHaptic(); } catch {}
              setNoteBlocksModal(false);
            }}
          />
          <Text style={[styles.modalTitle, font]}>Note Blocks</Text>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Reset note block preferences"
            onPress={() => {
              try { triggerLightHaptic(); } catch {}
              noteBlockPreferences.reset().catch(() => undefined);
            }}
            style={styles.noteBlockResetButton}>
            <Text style={[styles.noteBlockResetText, font]}>Reset</Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          style={styles.modalContent}
          scrollEnabled={!favoriteOrderDragPreview}
          contentContainerStyle={styles.noteBlockModalContent}
          showsVerticalScrollIndicator={false}>
          <View style={styles.noteBlockIntro}>
            <View style={styles.noteBlockIntroIcon}>
              <Ionicons name="grid" size={21} color={Colors.sage} />
            </View>
            <View style={styles.noteBlockIntroCopy}>
              <Text style={[styles.noteBlockIntroTitle, font]}>
                Make the picker yours
              </Text>
              <Text style={[styles.noteBlockIntroText, font]}>
                Visible blocks appear wherever that format is supported. Star as many favorites as you like for the initial bar.
              </Text>
            </View>
          </View>

          <View style={styles.noteBlockSelectionSummary}>
            <Ionicons name="star" size={18} color={Colors.faithGold} />
            <Text style={[styles.noteBlockSelectionSummaryText, font]}>
              {noteBlockPreferenceSnapshot.favoriteKinds.length}{' '}
              {noteBlockPreferenceSnapshot.favoriteKinds.length === 1
                ? 'favorite'
                : 'favorites'}{' '}
              selected
            </Text>
            <View style={styles.noteBlockVisibilitySummary}>
              <Ionicons name="eye-outline" size={16} color={Colors.sageMuted} />
              <Text style={[styles.noteBlockVisibilitySummaryText, font]}>
                {noteBlockPreferenceSnapshot.enabledKinds.length} visible
              </Text>
            </View>
          </View>

          {noteBlockPreferenceSnapshot.favoriteKinds.length > 1 && (
            <View style={styles.noteBlockOrderSection}>
              <Text style={[styles.noteBlockCategoryLabel, font]}>
                FAVORITE ORDER
              </Text>
              <Text style={[styles.noteBlockOrderHint, font]}>
                Drag the handles to set their order in the quick bar.
              </Text>
              <View style={styles.noteBlockOrderList}>
                {noteBlockPreferenceSnapshot.favoriteKinds.map(
                  (kind, index) => {
                    const definition = NOTE_BLOCK_REGISTRY[kind];
                    const label = definition?.pickerLabel || kind;
                    return (
                      <DraggableJournalBlock
                        key={kind}
                        blockId={kind}
                        selected
                        accessibilityLabel={`Reorder ${label} favorite`}
                        onAccessibilityMove={direction =>
                          moveFavoriteKind(kind, direction)
                        }
                        shiftY={(() => {
                          if (
                            !favoriteOrderDragPreview ||
                            favoriteOrderDragPreview.blockId === kind
                          ) {
                            return 0;
                          }
                          if (
                            favoriteOrderDragPreview.targetIndex >
                              favoriteOrderDragPreview.fromIndex &&
                            index > favoriteOrderDragPreview.fromIndex &&
                            index <= favoriteOrderDragPreview.targetIndex
                          ) {
                            return -favoriteOrderDragPreview.blockHeight;
                          }
                          if (
                            favoriteOrderDragPreview.targetIndex <
                              favoriteOrderDragPreview.fromIndex &&
                            index >= favoriteOrderDragPreview.targetIndex &&
                            index < favoriteOrderDragPreview.fromIndex
                          ) {
                            return favoriteOrderDragPreview.blockHeight;
                          }
                          return 0;
                        })()}
                        onSelect={() => undefined}
                        onLayout={layout =>
                          favoriteOrderLayoutsRef.current.set(kind, layout)
                        }
                        onDragStart={handleFavoriteDragStart}
                        onDragMove={handleFavoriteDragMove}
                        onDragEnd={handleFavoriteDragEnd}>
                        <View style={styles.noteBlockOrderRow}>
                          <Text style={[styles.noteBlockOrderIndex, font]}>
                            {index + 1}
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={[styles.noteBlockOrderLabel, font]}>
                            {label}
                          </Text>
                        </View>
                      </DraggableJournalBlock>
                    );
                  },
                )}
              </View>
            </View>
          )}

          {NOTE_BLOCK_CATEGORIES.map(category => {
            const definitions = PERSONALIZABLE_NOTE_BLOCKS.filter(
              definition => definition.category === category.id,
            );
            if (!definitions.length) {return null;}
            return (
              <View key={category.id} style={styles.noteBlockCategory}>
                <Text style={[styles.noteBlockCategoryLabel, font]}>
                  {category.label.toUpperCase()}
                </Text>
                <View style={styles.noteBlockGrid}>
                  {[0, 1].map(columnIndex => (
                    <View key={columnIndex} style={styles.noteBlockMasonryColumn}>
                      {definitions
                        .filter((_, index) => index % 2 === columnIndex)
                        .map(definition => {
                          const kind = definition.kind as SelectableJournalBlockKind;
                          const enabled = noteBlockPreferenceSnapshot.enabledKinds.includes(kind);
                          const favorite = noteBlockPreferenceSnapshot.favoriteKinds.includes(kind);
                          return (
                            <View
                              key={kind}
                              style={[
                                styles.noteBlockPreviewTile,
                                favorite && styles.noteBlockPreviewTileSelected,
                              ]}>
                              <TouchableOpacity
                                activeOpacity={0.8}
                                disabled={!enabled}
                                style={!enabled && styles.noteBlockFavoriteDisabled}
                                onPress={async () => {
                                  try { triggerSelectionHaptic(); } catch {}
                                  await noteBlockPreferences.toggleFavoriteKind(kind);
                                }}
                                accessibilityRole="checkbox"
                                accessibilityState={{checked: favorite, disabled: !enabled}}
                                accessibilityLabel={`${definition.pickerLabel}. ${definition.description}`}>
                                <View style={styles.noteBlockTileHeading}>
                                  <Text
                                    numberOfLines={1}
                                    style={[
                                      styles.noteBlockTileTitle,
                                      favorite && styles.noteBlockTileTitleSelected,
                                      font,
                                    ]}>
                                    {definition.pickerLabel}
                                  </Text>
                                  <Ionicons
                                    name={favorite ? 'star' : 'star-outline'}
                                    size={17}
                                    color={favorite ? Colors.faithGold : Colors.textGray}
                                  />
                                </View>
                                <NoteBlockCatalogPreview definition={definition} />
                              </TouchableOpacity>

                              <View style={styles.noteBlockVisibilityRow}>
                                <View style={styles.noteBlockVisibilityLabel}>
                                  <Ionicons
                                    name={enabled ? 'eye-outline' : 'eye-off-outline'}
                                    size={14}
                                    color={enabled ? Colors.sage : Colors.textGray}
                                  />
                                  <Text style={[styles.noteBlockVisibilityText, font]}>
                                    {enabled ? 'Visible' : 'Hidden'}
                                  </Text>
                                </View>
                                <Switch
                                  accessibilityLabel={`Show ${definition.pickerLabel} block`}
                                  value={enabled}
                                  trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
                                  thumbColor={Colors.hopeWhite}
                                  style={styles.noteBlockVisibilitySwitch}
                                  onValueChange={async value => {
                                    try { triggerSelectionHaptic(); } catch {}
                                    const changed = await noteBlockPreferences.setKindEnabled(kind, value);
                                    if (!changed) {
                                      Alert.alert(
                                        'Keep one block available',
                                        'At least one note block must remain available in every editor.',
                                      );
                                    }
                                  }}
                                />
                              </View>
                            </View>
                          );
                        })}
                    </View>
                  ))}
                </View>
              </View>
            );
          })}
        </ScrollView>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  const renderSettingsModal = () => (
    <PlatformPageSheetModal
      visible={settingsModal}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setSettingsModal(false)}
    >
      <SafeAreaView style={styles.modalContainer}>
        <View style={styles.modalHeader}>
          <HeaderBackButton color={Colors.hopeWhite} onPress={() => { try { triggerLightHaptic(); } catch {} setSettingsModal(false); }} />
          <Text style={[styles.modalTitle, font]}>Notifications</Text>
          <View style={styles.headerSpacer} />
        </View>

        <ScrollView style={styles.modalContent} showsVerticalScrollIndicator={false}>
          <View style={styles.settingGroup}>
            <TouchableOpacity
              style={styles.settingItem}
              onPress={async () => {
                try { triggerLightHaptic(); } catch {}
                await pushNotificationService.initialize(user?.id || '');
                const permissionsGranted = await pushNotificationService.requestPermissions();
                if (permissionsGranted) {
                  const storedToken = await pushNotificationService.getStoredToken();
                  if (storedToken) {
                    await pushNotificationService.saveDeviceToken(user?.id || '', storedToken);
                    Alert.alert('Success', 'Notifications enabled successfully');
                  }
                } else {
                  Alert.alert('Permissions Denied', 'Please enable notifications in your device settings');
                }
              }}
            >
              <View style={styles.permissionTextContainer}>
                <Text style={[styles.settingLabel, font]}>Enable Push Notifications</Text>
                <Text style={[styles.settingHint, font]}>
                  Re-register device token for push notifications
                </Text>
              </View>
              <Ionicons name="notifications-outline" size={20} color={theme.colors.chevronColor} />
            </TouchableOpacity>
          </View>

          <View style={styles.settingGroup}>
            <View style={styles.settingItem}>
              <Text style={[styles.settingLabel, font]}>Prayer Reminders</Text>
              <Switch
                value={notificationPrefs?.prayer_reminders ?? false}
                onValueChange={value => updatePref('prayer_reminders', value)}
                disabled={!notificationPrefs}
                trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
                thumbColor={Colors.hopeWhite}
              />
            </View>

            <View style={styles.settingItem}>
              <Text style={[styles.settingLabel, font]}>Journal Prompts</Text>
              <Switch
                value={notificationPrefs?.journal_prompts ?? false}
                onValueChange={value => updatePref('journal_prompts', value)}
                disabled={!notificationPrefs}
                trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
                thumbColor={Colors.hopeWhite}
              />
            </View>

            <View style={styles.settingItem}>
              <Text style={[styles.settingLabel, font]}>Progress Updates</Text>
              <Switch
                value={notificationPrefs?.milestone_celebrations ?? false}
                onValueChange={value => updatePref('milestone_celebrations', value)}
                disabled={!notificationPrefs}
                trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
                thumbColor={Colors.hopeWhite}
              />
            </View>

            <View style={styles.settingItem}>
              <Text style={[styles.settingLabel, font]}>Prayer Request Alerts</Text>
              <Switch
                value={notificationPrefs?.prayer_request_alerts ?? false}
                onValueChange={value => updatePref('prayer_request_alerts', value)}
                disabled={!notificationPrefs}
                trackColor={{false: Colors.lightGray, true: Colors.sageMuted}}
                thumbColor={Colors.hopeWhite}
              />
            </View>

          </View>
        </ScrollView>
      </SafeAreaView>
    </PlatformPageSheetModal>
  );

  // Remove loading gate; render UI immediately

  const profileContent = (
    <>
      <View style={[styles.bodyContainer, { backgroundColor: theme.colors.lightBackground }]}>
        <ScrollView
          ref={profileScroll}
          style={styles.scrollView}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={[
            styles.scrollContent,
            // Keep notch clearance inside the content so it scrolls away.
            isMoreTab && { paddingTop: insets.top + 18 },
            { paddingBottom: insets.bottom + (isMoreTab ? 80 : 50) },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              progressViewOffset={isMoreTab ? insets.top : 0}
            />
          }
          showsVerticalScrollIndicator={false}
        >
          {renderEntry(0, <View style={[styles.headerWrapper, { backgroundColor: theme.colors.lightBackground }]}>
            {renderProfileHeader()}
          </View>)}
          {renderEntry(1, <View style={styles.streakSection}>
            <FaithfulRhythmsCard variant="profile" returnToMore={isMoreTab} />
          </View>)}
          {renderEntry(2, renderGospelSection())}
          {renderEntry(3, renderReflectionSection())}
          {renderEntry(4, renderMenuOptions())}
          {/* POST-LAUNCH: {renderFamilyManagementSection()} */}
          <View onLayout={event => setBackupTop(event.nativeEvent.layout.y)}>
            {renderEntry(5, renderJournalCloudSection())}
          </View>
          {renderEntry(6, renderAppBehaviorSection())}
          {renderEntry(7, renderCommunitySection())}
          {renderEntry(8, renderHelpSupportSection())}
          {renderEntry(9, renderLegalPrivacySection())}
          {isAdmin && renderEntry(10, renderAdminSection())}
          {renderEntry(11, renderLogoutSection())}
        </ScrollView>
      </View>

      {renderEditProfileModal()}
      {renderDeleteAccountModal()}
      {renderYearPickerModal()}
      {renderWeekStartModal()}
      {renderBibleVersionModal()}
      {renderAppearanceModal()}
      {renderNoteBlocksModal()}
      {renderSystemPermissionsModal()}
      {renderSettingsModal()}
      {renderReportBugModal()}
      {renderFeatureModal()}

    </>
  );

  if (isAndroidSheet) {
    return (
      <View style={styles.androidModalRoot}>
        <Animated.View
          pointerEvents="none"
          style={[styles.androidBackdrop, { opacity: androidBackdropOpacity }]}
        />
        <Pressable style={StyleSheet.absoluteFill} onPress={dismissAndroidRoute} />
        <Animated.View
          style={[
            styles.androidRouteSheet,
            {
              backgroundColor: theme.colors.lightBackground,
              transform: [{ translateY: androidSheetTranslateY }],
            },
          ]}
        >
          <SafeAreaView
            edges={['left', 'right']}
            style={[
              styles.container,
              { backgroundColor: theme.colors.lightBackground },
            ]}
          >
            {profileContent}
          </SafeAreaView>
        </Animated.View>
      </View>
    );
  }

  return (
    <SafeAreaView
      edges={isMoreTab ? ['left', 'right'] : ['top']}
      style={[
        styles.container,
        { backgroundColor: theme.colors.lightBackground },
      ]}
    >
      {profileContent}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.lightBackground,
  },
  androidModalRoot: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'transparent',
  },
  androidBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  androidRouteSheet: {
    flex: 0,
    width: '100%',
    height: '92%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: 18,
    paddingBottom: 0,
  },
  bodyContainer: {
    position: 'relative',
    zIndex: 0,
    elevation: 0,
    marginTop: 0,
    backgroundColor: Colors.lightBackground,
    paddingHorizontal: 12,
    paddingTop: 0,
    paddingBottom: 0,
    flex: 1,
  },
  streakSection: {
    paddingHorizontal: 0,
    paddingBottom: 16,
    marginHorizontal: 12,
    marginBottom: 20,
  },
  headerWrapper: {
    position: 'relative',
    zIndex: 20,
    overflow: 'visible',
    paddingTop: 18,
  },
  // Settings & Appearance modal chips
  settingItemColumn: {
    backgroundColor: 'transparent',
    marginBottom: 16,
  },
  settingChipsRow: {
    flexDirection: 'row',
    gap: 8 as any,
    flexWrap: 'wrap',
    marginTop: 8,
  },
  chip: {
    alignSelf: 'flex-start',
    paddingVertical: 8,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 50,
    backgroundColor: Colors.hopeWhite,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    height: 36,
  },
  chipActive: {
    backgroundColor: Colors.sage,
    borderColor: Colors.sage,
  },
  chipText: {
    color: Colors.text,
    fontWeight: '600',
    fontSize: 13,
  },
  chipTextActive: {
    color: Colors.hopeWhite,
  },
  fontNote: {
    fontSize: 12,
    color: Colors.textGray,
    marginTop: 8,
    fontStyle: 'italic',
  },
  headerGradient: {
    paddingBottom: 20,
    backgroundColor: Colors.sageMuted,
  },
  profileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  avatarContainer: {
    position: 'relative',
  },
  avatar: {
    width: 80,
    height: 80,
    borderRadius: 40,
    borderWidth: 3,
    borderColor: '#FFFEFA',
  },
  defaultAvatar: {
    backgroundColor: '#DFE4DD',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalEditAvatarButton: {
    position: 'absolute',
    bottom: -1,
    right: -1,
    backgroundColor: Colors.hopeWhite,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 0,
  },
  profileInfo: {
    flex: 1,
    marginLeft: 16,
  },
  userName: {
    fontSize: 24,
    fontWeight: 'bold',
    color: '#FFFEFA',
    marginBottom: 4,
  },
  userEmail: {
    fontSize: 14,
    color: 'rgba(255, 255, 255, 0.8)',
    marginBottom: 8,
  },
  userBio: {
    fontSize: 14,
    color: 'rgba(255, 255, 255, 0.9)',
    marginBottom: 12,
  },
  levelContainer: {
    marginTop: 8,
  },
  levelText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#FFFEFA',
    marginBottom: 4,
  },
  progressBar: {
    height: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
    borderRadius: 3,
    marginBottom: 4,
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#FFFEFA',
    borderRadius: 3,
  },
  faithPointsText: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.8)',
  },
  editButton: {
    padding: 8,
  },
  statsContainer: {
    padding: 20,
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: Colors.text,
    marginBottom: 16,
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  statCard: {
    width: (width - 60) / 3,
    backgroundColor: '#FFFEFA',
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
    marginBottom: 12,
    shadowColor: '#29342E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  statNumber: {
    fontSize: 24,
    fontWeight: 'bold',
    color: Colors.text,
    marginTop: 8,
    marginBottom: 4,
  },
  statLabel: {
    fontSize: 12,
    color: Colors.textGray,
    textAlign: 'center',
  },
  badgesContainer: {
    paddingHorizontal: 20,
    marginBottom: 20,
  },
  fullBleedContainer: {
    marginHorizontal: -20,
  },
  fullBleedContent: {
    paddingHorizontal: 0,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  viewAllText: {
    fontSize: 14,
    color: Colors.hopeWhite,
    alignItems: 'center',
    marginRight: 16,
    width: 72,
  },
  badgeIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: Colors.modalBlue,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
    shadowColor: '#29342E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 2,
  },
  badgeEmoji: {
    fontSize: 20,
  },
  badgeName: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.text,
    textAlign: 'center',
    marginBottom: 2,
  },
  badgePoints: {
    fontSize: 10,
    color: Colors.sage,
    fontWeight: '500',
  },
  menuContainer: {
    marginHorizontal: 12,
    borderRadius: 20,
    marginBottom: 20,
    borderWidth: 0,
    borderColor: 'transparent',
    backgroundColor: Colors.hopeWhite,
    overflow: 'hidden',
    width: 'auto',
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderBottomWidth: 0,
    borderBottomColor: 'transparent',
  },
  menuItemSpaced: {
    paddingVertical: 14,
  },
  menuText: {
    flex: 1,
    fontSize: 16,
    color: Colors.text,
    marginLeft: 10,
  },
  menuSubtext: {
    fontSize: 13,
    color: Colors.textGray,
    marginLeft: 10,
    marginTop: 2,
  },
  menuValueText: {
    fontSize: 14,
    color: Colors.textGray,
    marginRight: 8,
  },
  featureMenuCopy: {
    flex: 1,
    marginLeft: 10,
  },
  featureMenuTitle: {
    fontSize: 16,
    color: Colors.text,
  },
  featureMenuSubtitle: {
    fontSize: 14,
    color: Colors.textGray,
    marginTop: 2,
    marginRight: 8,
  },
  menuIconBox: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: Colors.anchorBlueLight,
    borderWidth: 1,
    borderColor: Colors.lightBorder,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  logoutItem: {
    borderBottomWidth: 0,
  },
  logoutText: {
    color: Colors.alertCoral,
  },
  modalContainer: {
    flex: 1,
    backgroundColor: Colors.hopeWhite,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 0,
    borderBottomColor: 'transparent',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.text,
  },
  cancelText: {
    fontSize: 16,
    color: Colors.textGray,
    opacity: 0.8,
  },
  saveText: {
    fontSize: 16,
    color: Colors.sage,
    fontWeight: '600',
  },
  saveTextDisabled: {
    opacity: 0.5,
  },
  modalContent: {
    flex: 1,
    padding: 20,
  },
  bugInput: {
    minHeight: 160,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderRadius: 30,
    padding: 12,
    fontSize: 16,
    color: Colors.hopeWhite,
  },
  bugHint: {
    marginTop: 10,
    fontSize: 12,
    color: 'rgba(255,255,255,0.75)',
    textAlign: 'center',
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.textGray,
    marginBottom: 8,
    marginTop: 16,
    letterSpacing: 0.6,
  },
  sectionLabelRight: {
    textAlign: 'left',
    marginLeft: 20,
    marginBottom: 8,
  },
  nameContainer: {
    flexDirection: 'column',
    alignItems: 'stretch',
    borderWidth: 1,
    borderColor: Colors.lightBorder,
    backgroundColor: Colors.hopeWhite,
    borderRadius: 20,
  },
  nameField: {
    width: '100%',
    paddingVertical: 12,
    paddingHorizontal: 12,
    fontSize: 16,
    color: Colors.text,
  },
  nameDivider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
    backgroundColor: Colors.lightBorder,
  },
  // Edit Profile modal avatar styles
  modalAvatarSection: {
    alignItems: 'center',
    paddingVertical: 16,
  },
  modalAvatarContainer: {
    width: 96,
    height: 96,
    position: 'relative',
  },
  modalAvatar: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: 'transparent',
    resizeMode: 'cover',
  },
  modalInitialAvatar: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.sage,
  },
  modalInitialLetter: {
    fontSize: 40,
    fontWeight: '700',
    color: Colors.hopeWhite,
  },
  inputGroup: {
    marginBottom: 20,
  },
  inputLabel: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.hopeWhite,
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderRadius: 8,
    padding: 12,
    fontSize: 16,
    color: Colors.hopeWhite,
    textTransform: 'capitalize',
  },
  settingItemColumnNotification: {
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: Colors.gentleBorder,
  },
  permissionActionButton: {
    marginTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: Colors.alertCoral,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  permissionActionText: {
    color: Colors.hopeWhite,
    fontSize: 15,
    fontWeight: '600',
  },
  headerSpacer: {
    width: 52,
  },
  permissionTextContainer: {
    flex: 1,
    marginRight: 12,
  },
  settingHint: {
    fontSize: 14,
    color: Colors.textGray,
    marginTop: 8,
    fontStyle: 'italic',
  },
  quietHoursContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 8,
    marginBottom: 8,
  },
  timePickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 0.45,
  },
  timeLabel: {
    fontSize: 14,
    color: Colors.hopeWhite,
    marginRight: 8,
  },
  timeValue: {
    fontSize: 16,
    color: Colors.hopeWhite,
    fontWeight: '600',
  },
  timePickerModal: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  timePickerContainer: {
    backgroundColor: Colors.sage,
    borderRadius: 30,
    padding: 20,
    width: '85%',
    maxWidth: 400,
  },
  timePickerTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: Colors.hopeWhite,
    textAlign: 'center',
    marginBottom: 16,
  },
  timePickerDoneButton: {
    backgroundColor: Colors.alertCoral,
    marginTop: 16,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  timePickerDoneText: {
    color: Colors.hopeWhite,
    fontSize: 16,
    fontWeight: '600',
  },
  yearPickerModalContainer: {
    zIndex: 9999,
    elevation: 9999,
  },
  // Subscription and Usage Styles
  subscriptionContainer: {
    paddingHorizontal: 20,
    marginBottom: 20,
  },
  subscriptionCard: {
    backgroundColor: '#FFFEFA',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    shadowColor: '#29342E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  trialCard: {
    borderWidth: 2,
    borderColor: Colors.warning,
  },
  subscriptionHeader: {
    marginBottom: 8,
  },
  subscriptionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  subscriptionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.text,
    marginLeft: 8,
  },
  trialBadge: {
    backgroundColor: Colors.warning,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    alignSelf: 'flex-start',
  },
  trialBadgeText: {
    color: '#FFFEFA',
    fontSize: 12,
    fontWeight: 'bold',
  },
  subscriptionStatus: {
    fontSize: 14,
    color: Colors.textGray,
  },
  usageGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  usageCard: {
    backgroundColor: Colors.sanctuaryWhite,
    borderRadius: 8,
    padding: 12,
    flex: 0.48,
  },
  usageHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  usageTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
    marginLeft: 6,
  },
  usageNumbers: {
    fontSize: 20,
    fontWeight: 'bold',
    color: Colors.sage,
    marginBottom: 4,
  },
  usageLabel: {
    fontSize: 12,
    color: Colors.textGray,
  },
  upgradeButton: {
    backgroundColor: Colors.sage,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 8,
  },
  upgradeButtonText: {
    color: '#FFFEFA',
    fontSize: 16,
    fontWeight: 'bold',
    marginRight: 8,
  },
  // Compact stats (Streak & Badges only)
  compactStatsContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginHorizontal: 20,
    marginBottom: 20,
  },
  compactStatCard: {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.modalBlue,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    paddingVertical: 12,
    paddingHorizontal: 12,
    flex: 0.48,
    shadowColor: '#29342E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  compactStatContent: {
    marginLeft: 0,
    marginTop: 6,
    alignItems: 'center',
  },
  compactStatNumber: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.hopeWhite,
  },
  compactStatLabel: {
    fontSize: 12,
    color: Colors.textGray,
    marginTop: 2,
  },
  // Modern counters for Playbooks
  countersContainer: {
    paddingHorizontal: 20,
    marginBottom: 20,
  },
  countersRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  counterCard: {
    backgroundColor: Colors.modalBlue,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    padding: 14,
    flex: 0.48,
    marginTop: 8,
    marginBottom: 12,
    shadowColor: '#29342E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  counterHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  counterTitle: {
    marginLeft: 8,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.hopeWhite,
  },
  counterNumbers: {
    marginTop: 6,
    fontSize: 18,
    fontWeight: '700',
    color: Colors.hopeWhite,
  },
  progressTrack: {
    height: 8,
    backgroundColor: Colors.lightPurple,
    borderRadius: 6,
    overflow: 'hidden',
    marginTop: 8,
    width: '82%',
  },
  progressValue: {
    height: 8,
    backgroundColor: Colors.sage,
    borderRadius: 6,
  },
  progressValueAlt: {
    height: 8,
    backgroundColor: Colors.ministryPurple,
    borderRadius: 6,
  },
  weekDayContent: { padding: 20, paddingBottom: 28 },
  weekDayDescription: { fontSize: 14, color: Colors.textGray, lineHeight: 21, marginBottom: 24 },
  weekDayOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14, paddingHorizontal: 18, backgroundColor: Colors.hopeWhite, borderRadius: 20, borderWidth: 1, borderColor: Colors.cardBorder },
  weekDayOptionSelected: { backgroundColor: Colors.actionBackground, borderColor: Colors.sageMuted },
  weekDayLabel: { color: Colors.text, fontSize: 15, fontWeight: '500' },
  weekDayLabelSelected: { color: Colors.sage },
  // Week Start Modal Styles
  settingDescription: {
    fontSize: 14,
    color: Colors.textGray,
    marginBottom: 24,
    lineHeight: 20,
  },
  weekStartOptions: {
    gap: 12,
  },
  weekStartOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 18,
    backgroundColor: Colors.hopeWhite,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
  },
  weekStartOptionSelected: {
    backgroundColor: Colors.actionBackground,
    borderColor: Colors.sageMuted,
  },
  weekStartOptionContent: {
    flex: 1,
  },
  weekStartOptionLabel: {
    fontSize: 15,
    fontWeight: '500',
    color: Colors.text,
    marginBottom: 2,
  },
  weekStartOptionLabelSelected: {
    color: Colors.sage,
  },
  weekStartOptionDescription: {
    fontSize: 13,
    color: Colors.textGray,
  },
  yearSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: Colors.lightBorder,
    backgroundColor: Colors.hopeWhite,
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  yearSelectorText: {
    fontSize: 16,
    color: Colors.text,
  },
  yearPickerList: {
    maxHeight: 300,
  },
  yearOption: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.lightBorder,
  },
  yearOptionSelected: {
    backgroundColor: Colors.anchorBlueLight,
  },
  yearOptionText: {
    fontSize: 16,
    color: Colors.text,
    textAlign: 'center',
  },
  yearOptionTextSelected: {
    color: Colors.alertCoral,
    fontWeight: '600',
  },
  spacer: {
    height: 12,
  },
  twitterIconText: {
    color: Colors.sage,
    fontSize: 16,
    fontWeight: '800',
  },
  bibleModalScrollView: {
    flex: 1,
  },
  bibleModalScrollContent: {
    paddingTop: 20,
    paddingHorizontal: 20,
    paddingBottom: 0,
  },
  bibleModalScrollInset: {
    bottom: 0,
  },
  textAlignCenter: {
    textAlign: 'center',
  },
  paddingBottom20: {
    paddingBottom: 20,
  },
  yearPickerContainer: {
    marginTop: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  yearPickerRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  yearPickerCancelButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingVertical: 15,
    borderRadius: 50,
    minWidth: 100,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.15)',
    shadowColor: '#29342E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  yearPickerDoneButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingVertical: 15,
    borderRadius: 50,
    minWidth: 100,
    backgroundColor: Colors.alertCoral,
    shadowColor: '#29342E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  deleteAccountButton: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    backgroundColor: 'rgba(255, 59, 48, 0.15)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255, 59, 48, 0.5)',
  },
  deleteAccountIcon: {
    marginRight: 8,
  },
  deleteAccountTextContainer: {
    flex: 1,
  },
  deleteAccountTitle: {
    color: Colors.alertCoral,
    fontSize: 16,
    fontWeight: 'bold',
  },
  deleteAccountDescription: {
    color: Colors.textGray,
    fontSize: 12,
    marginTop: 4,
  },
  // Modal styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  modalCard: {
    backgroundColor: Colors.sage,
    borderRadius: 48,
    width: '100%',
    maxWidth: 400,
    paddingVertical: 24,
    paddingHorizontal: 20,
  },
  modalCloseButton: {
    position: 'absolute',
    top: 16,
    right: 16,
    width: 42,
    height: 42,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.09)',
    borderRadius: 999,
    zIndex: 100,
  },
  modalSpacer: {
    width: 48,
  },
  modalDescription: {
    color: Colors.textGray,
    fontSize: 12,
    marginTop: 6,
  },
  modalDescriptionContainer: {
    paddingBottom: 20,
  },
  deleteButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.alertCoral,
    borderRadius: 50,
    paddingVertical: 15,
    paddingHorizontal: 28,
    marginTop: 16,
  },
  deleteButtonText: {
    color: Colors.hopeWhite,
    fontSize: 16,
    fontWeight: '600',
  },
  deleteButtonDisabled: {
    opacity: 0.5,
  },
  deleteButtonEnabled: {
    opacity: 1,
  },
  gracePeriodInfo: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderRadius: 8,
  },
  gracePeriodText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textGray,
    marginLeft: 8,
  },
  // Icon styles
  iconWithMargin: {
    marginRight: 8,
  },
  // Text styles
  cancelButtonText: {
    color: Colors.hopeWhite,
    fontSize: 16,
  },
  doneButtonText: {
    color: Colors.hopeWhite,
    fontSize: 16,
  },
  descriptionText: {
    color: Colors.textGray,
    fontSize: 12,
    marginTop: 4,
  },
  flex1: {
    flex: 1,
  },
  paddingTop22: {
    paddingTop: 22,
  },
  bibleVersionNoteContainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 20,
    backgroundColor: Colors.actionBackground,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
  },
  bibleVersionNoteIcon: {
    marginRight: 12,
    marginTop: 1,
  },
  bibleVersionNote: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.text,
    flex: 1,
  },
  settingGroup: {
    marginBottom: 16,
  },
  settingItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.2)',
  },
  settingLabel: {
    fontSize: 14,
    color: Colors.text,
  },
  noteBlockResetButton: {
    minWidth: 48,
    minHeight: 36,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  noteBlockResetText: {fontSize: 13, color: Colors.sage, fontWeight: '600'},
  noteBlockModalContent: {paddingBottom: 42},
  noteBlockIntro: {
    flexDirection: 'row',
    gap: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 18,
    backgroundColor: Colors.lightBackground,
  },
  noteBlockIntroIcon: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: Colors.anchorBlueLight,
  },
  noteBlockIntroCopy: {flex: 1},
  noteBlockIntroTitle: {fontSize: 15, fontWeight: '700', color: Colors.text},
  noteBlockIntroText: {
    marginTop: 3,
    fontSize: 12,
    lineHeight: 18,
    color: Colors.textGray,
  },
  noteBlockSelectionSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    minHeight: 46,
    marginTop: 14,
    paddingHorizontal: 14,
    borderRadius: 15,
    backgroundColor: Colors.anchorBlueLight,
  },
  noteBlockSelectionSummaryText: {fontSize: 12, color: Colors.sage},
  noteBlockVisibilitySummary: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  noteBlockVisibilitySummaryText: {fontSize: 10, color: Colors.sageMuted},
  noteBlockCategory: {marginTop: 22},
  noteBlockCategoryLabel: {
    marginBottom: 8,
    marginLeft: 4,
    fontSize: 10,
    lineHeight: 15,
    letterSpacing: 1.1,
    color: Colors.sageMuted,
    fontWeight: '700',
  },
  noteBlockGrid: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  noteBlockMasonryColumn: {flex: 1, gap: 10},
  noteBlockPreviewTile: {
    width: '100%',
    padding: 9,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    backgroundColor: Colors.cardBackground,
  },
  noteBlockPreviewTileSelected: {
    borderWidth: 2,
    borderColor: Colors.sage,
    backgroundColor: Colors.anchorBlueLight,
    padding: 8,
  },
  noteBlockFavoriteDisabled: {opacity: 0.48},
  noteBlockTileHeading: {
    height: 25,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 5,
  },
  noteBlockTileTitle: {
    flex: 1,
    color: Colors.text,
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  noteBlockTileTitleSelected: {color: Colors.sage},
  noteBlockVisibilityRow: {
    minHeight: 35,
    marginTop: 7,
    paddingTop: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: Colors.cardBorder,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  noteBlockVisibilityLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  noteBlockVisibilityText: {fontSize: 10, color: Colors.textGray},
  noteBlockVisibilitySwitch: {transform: [{scaleX: 0.72}, {scaleY: 0.72}]},
  noteBlockOrderSection: {marginTop: 20},
  noteBlockOrderHint: {
    marginBottom: 10,
    marginLeft: 4,
    fontSize: 11,
    lineHeight: 16,
    color: Colors.textGray,
  },
  noteBlockOrderList: {gap: FAVORITE_ORDER_GAP, paddingLeft: 26},
  noteBlockOrderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingVertical: 6,
    paddingLeft: 14,
    paddingRight: 14,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 14,
    backgroundColor: Colors.cardBackground,
  },
  noteBlockOrderIndex: {
    width: 22,
    fontSize: 12,
    fontWeight: '700',
    color: Colors.sageMuted,
  },
  noteBlockOrderLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
});  // Removed test button styles

export default withErrorBoundary(UserProfileScreen, 'UserProfileScreen');
