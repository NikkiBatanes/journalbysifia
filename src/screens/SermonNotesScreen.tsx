import {isSavedNotePracticeAccount} from '../dev/savedNotePracticeAccount';
import {needsJournalPhotoResolution, resolveJournalPhoto} from '../storage/journalManagedPhoto';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Alert,
  Animated,
  AppState,
  DeviceEventEmitter,
  Easing,
  Keyboard,
  Linking,
  PanResponder,
  Platform,
  ScrollView,
  Share,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import RNShare from 'react-native-share';
import {generatePDF} from 'react-native-html-to-pdf';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFocusEffect} from '@react-navigation/native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import {Pencil, Sparkles, Trash2} from 'lucide-react-native';

import {BibleCopyrightModal} from '../components/BibleCopyrightModal';
import ScriptureReaderModal from '../components/ScriptureReaderModal';
import ShareComposer from '../components/TruthToCarryShareComposer';
import ShareDropdownModal from '../components/ShareDropdownModal';
import ThemedText from '../components/common/ThemedText';
import {useScroll} from '../context/ScrollContext';
import {useAuth} from '../context/IndustryStandardAuthContext';
import {
  type LocalReflectionEntry,
  createLocalReflection,
  deleteLocalReflection,
  getLocalReflection,
  getLocalReflections,
  updateLocalReflection,
} from '../storage/reflectionStorage';
import {
  clearSessionNotesDraft,
  loadSessionNotesDraft,
  saveSessionNotesDraft,
  type SessionNotesDraftInput,
} from '../storage/sessionNotesDraftStorage';
import {
  getScripturePassage,
  type ScriptureReaderResult,
} from '../services/scriptureReaderService';
import {useNetworkStore} from '../services/network/networkManager';
import {
  claimFaithfulRhythmCelebration,
  FAITHFUL_RHYTHM_UPDATED,
  getFaithfulRhythmsSnapshot,
} from '../services/faithfulRhythmService';
import {Colors} from '../theme/colors';
import {Fonts} from '../theme/fonts';
import {formatSessionNoteHeaderDate, toLocalDateString} from '../utils/date';
import {formatBibleVerse} from '../utils/textFormatting';
import {triggerLightHaptic, triggerMediumHaptic} from '../utils/haptics';
import {
  JOURNAL_BLOCKS,
  NOTE_BLOCK_REGISTRY,
  SERMON_BLOCK_KINDS,
  JournalBlockIcon,
  createJournalBlock,
  formatJournalAttribution,
  getJournalTableCellAlignment,
  hasMeaningfulJournalBlock,
  JOURNAL_BLOCK_GAP,
  prepareJournalBlocksForSave,
  type JournalBlock,
  type JournalBlockKind,
} from '../components/journal/shared/journalBlocks';
import {
  createJournalPickerEntrance,
  JournalBlockPickerMenu,
  JournalComposerBar,
} from '../components/journal/shared/JournalComposer';
import {JournalBlockEditor} from '../components/journal/shared/JournalBlockEditor';
import NoteBlockFrame from '../components/journal/shared/NoteBlockFrame';
import JournalTextInput from '../components/journal/shared/JournalTextInput';
import {ScriptureLookupInput} from '../components/journal/shared/ScriptureLookupInput';
import ScriptureLoadingSkeleton from '../components/scripture/ScriptureLoadingSkeleton';
import JournalColumnBlock from '../components/journal/shared/JournalColumnBlock';
import DraggableJournalBlock from '../components/journal/shared/DraggableJournalBlock';
import JournalPhotoSourcePicker from '../components/journal/shared/JournalPhotoSourcePicker';
import {
  insertJournalBlock,
  removeJournalBlock,
  reorderJournalBlock,
  resolveJournalBlockDropIndex,
  updateJournalBlock,
} from '../components/journal/shared/journalBlockOperations';
import {
  SESSION_NOTE_TYPES,
  getSessionNoteConfig,
  getSessionNoteContext,
  getSessionNoteReflectionCopy,
  normalizeSessionNoteType,
  resolveSessionNoteType,
  sessionNoteTypeLabel,
  type SessionNoteType,
} from '../types/sessionNotes';

const AnimatedTouchableOpacity =
  Animated.createAnimatedComponent(TouchableOpacity);

type BlockKind = JournalBlockKind;
type NoteBlock = JournalBlock;

export const BLOCKS = JOURNAL_BLOCKS;
export const BlockIcon = JournalBlockIcon;
const CAPTURE_KINDS = SERMON_BLOCK_KINDS;
const newBlock = createJournalBlock;

const normalizeLink = (value: string): string | null => {
  const candidate = value.trim();
  if (!candidate) {
    return null;
  }
  const url = /^https?:\/\//i.test(candidate)
    ? candidate
    : `https://${candidate}`;
  return /^https?:\/\/[^\s]+\.[^\s]+$/i.test(url) ? url : null;
};

const escapeHtml = (value = '') =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const sessionBlockToHtml = (block: NoteBlock) => {
  const text = escapeHtml(block.text).replace(/\n/g, '<br>');
  if (block.kind === 'section') {
    if (block.sectionSource === 'outline') {
      return `<h2 style="font-size:18px; color:#526A5B; border-left:4px solid #526A5B; padding-left:10px; margin:22px 0 12px;">${text}</h2>`;
    }
    return `<div style="display:flex;align-items:center;gap:10px;margin:22px 0 12px;"><span style="display:inline-block;width:32px;height:2px;border-radius:1px;background:#526A5B;flex:none;"></span><h2 style="font-size:18px;color:#526A5B;margin:0;">${text}</h2></div>`;
  }
  if (block.kind === 'action') {
    return `<p style="margin:0 0 12px; font-size:14px; line-height:20px; color:#29342E;${
      block.completed ? 'text-decoration:line-through;opacity:.65;' : ''
    }">${block.completed ? '☑' : '☐'} ${text}</p>`;
  }
  if (block.kind === 'photo') {
    return `<div style="margin:0 0 16px;">${
      block.uri
        ? `<img src="${escapeHtml(
            block.uri,
          )}" style="display:block;width:100%;max-height:360px;object-fit:cover;border-radius:12px;" />`
        : ''
    }${
      text ? `<p style="font-size:12px;color:#59635D;">${text}</p>` : ''
    }</div>`;
  }
  if (block.kind === 'voice') {
    const seconds = Math.max(0, Math.round((block.durationMillis || 0) / 1000));
    const duration = `${Math.floor(seconds / 60)}:${String(
      seconds % 60,
    ).padStart(2, '0')}`;
    return `<div style="margin:0 0 14px;padding:12px;border:1px solid #D9DED9;border-radius:12px;"><strong style="color:#526A5B;">Voice Note · ${duration}</strong>${
      text ? `<p style="font-size:13px;line-height:19px;">${text}</p>` : ''
    }</div>`;
  }
  if (block.kind === 'table') {
    const rows = (block.tableRows || [])
      .map(
        (row, rowIndex) =>
          `<tr>${row
            .map(
              (cell, columnIndex) =>
                `<${
                  rowIndex === 0 ? 'th' : 'td'
                } style="border:1px solid #D9DED9;padding:6px;text-align:${getJournalTableCellAlignment(
                  block.tableCellAlignments,
                  rowIndex,
                  columnIndex,
                )};">${escapeHtml(cell)}</${rowIndex === 0 ? 'th' : 'td'}>`,
            )
            .join('')}</tr>`,
      )
      .join('');
    return `<table style="width:100%;border-collapse:collapse;margin:0 0 16px;font-size:12px;">${rows}</table>`;
  }
  if (block.kind === 'bullets' || block.kind === 'numbered') {
    const tag = block.kind === 'numbered' ? 'ol' : 'ul';
    const title = text
      ? `<strong style="display:block;margin:0 0 6px;font-size:15px;color:#29342E;">${text}</strong>`
      : '';
    const items = (block.points || [])
      .filter(point => point.trim())
      .map(point => `<li>${escapeHtml(point)}</li>`)
      .join('');
    return `<div style="margin:0 0 16px;">${title}<${tag} style="margin:0;padding-left:24px;font-size:14px;line-height:20px;">${items}</${tag}></div>`;
  }
  if (block.kind === 'outline') {
    const points = (block.points || [])
      .filter(point => point.trim())
      .map(point => `<li>${escapeHtml(point)}</li>`)
      .join('');
    return `<div style="margin:0 0 16px;"><strong style="font-size:10px;letter-spacing:1px;color:#526A5B;">${
      BLOCKS.outline.label
    }</strong>${text ? `<p>${text}</p>` : ''}${
      points ? `<ol>${points}</ol>` : ''
    }</div>`;
  }
  if (block.kind === 'language') {
    const originalLanguage = (block.languageKind || 'original').toUpperCase();
    const englishWord = escapeHtml(block.englishWord?.trim() || '');
    const originalWord = `<div style="flex:1;"><span style="display:block;font-size:9px;letter-spacing:1px;color:#526A5B;">${originalLanguage} WORD</span><span style="display:block;margin-top:4px;font-size:17px;font-weight:700;color:#29342E;">${text}</span></div>`;
    const wordConnection = englishWord
      ? `<div style="display:flex;align-items:center;gap:12px;margin-top:8px;padding:10px;border:1px solid #D5DED6;border-radius:10px;background:#EAEFEA;"><div style="flex:1;"><span style="display:block;font-size:9px;letter-spacing:1px;color:#526A5B;">ENGLISH IN THE VERSE</span><span style="display:block;margin-top:4px;font-size:14px;color:#29342E;">${englishWord}</span></div><span style="color:#526A5B;">→</span>${originalWord}</div>`
      : `<div style="margin-top:8px;padding:10px;border:1px solid #D5DED6;border-radius:10px;background:#EAEFEA;">${originalWord}</div>`;
    const detail = (label: string, value?: string) =>
      value?.trim()
        ? `<div style="margin-top:10px;"><strong style="display:block;font-size:9px;letter-spacing:1px;color:#526A5B;">${label}</strong><span style="font-size:12px;line-height:18px;color:#59635D;">${escapeHtml(
            value.trim(),
          ).replace(/\n/g, '<br>')}</span></div>`
        : '';
    return `<div style="margin:0 0 14px;"><strong style="font-size:10px;letter-spacing:1px;color:#526A5B;">${
      BLOCKS.language.label
    }</strong>${wordConnection}${detail(
      'MEANING IN CONTEXT',
      block.meaning,
    )}${detail('PRONUNCIATION', block.secondary)}${detail(
      'WORD ORIGIN',
      block.origin,
    )}${detail('SCRIPTURE', block.reference)}</div>`;
  }
  const config = block.kind === 'text' ? null : BLOCKS[block.kind];
  const secondary = [
    block.kind === 'quote'
      ? formatJournalAttribution(block.secondary)
      : block.secondary,
    block.note,
    block.englishWord,
    block.meaning,
    block.origin,
  ]
    .filter(Boolean)
    .map(value => escapeHtml(value).replace(/\n/g, '<br>'))
    .join('<br>');
  return `<div style="margin:0 0 14px;">${
    config
      ? `<strong style="font-size:10px;letter-spacing:1px;color:#526A5B;">${config.label}</strong>`
      : ''
  }${
    text
      ? `<p style="margin:4px 0 0;font-size:14px;line-height:20px;color:#29342E;">${text}</p>`
      : ''
  }${
    secondary
      ? `<p style="margin:5px 0 0;font-size:12px;line-height:18px;color:#59635D;">${secondary}</p>`
      : ''
  }</div>`;
};

const SermonNotesScreen = ({navigation, route}: any) => {
  const isOnline = useNetworkStore(state => state.isOnline);
  const {height: screenHeight} = useWindowDimensions();
  const {user, preferences} = useAuth();
  const bibleVersion = useMemo(
    () =>
      (user as any)?.user_metadata?.preferences?.content?.bibleVersion ||
      'NASB',
    [user],
  );
  const {setShowTabBar, collapsedTabBarCenterY, setCollapsedTabBarCenterY} =
    useScroll();
  const insets = useSafeAreaInsets();
  const screenRef = useRef<View>(null);
  const [screenBottomY, setScreenBottomY] = useState<number | null>(null);
  const restingComposerBottom =
    collapsedTabBarCenterY !== null && screenBottomY !== null
      ? Math.max(0, screenBottomY - collapsedTabBarCenterY - 28)
      : Math.max(insets.bottom, 8);
  const scrollRef = useRef<ScrollView>(null);
  const titleInputRef = useRef<TextInput>(null);
  const speakerInputRef = useRef<TextInput>(null);
  const seriesInputRef = useRef<TextInput>(null);
  const pendingSeriesFocusRef = useRef(false);
  const scriptureInputRef = useRef<TextInput>(null);
  const churchInputRef = useRef<TextInput>(null);
  const inputLayouts = useRef<{
    [key: string]: {y: number; height: number; absolute?: boolean};
  }>({});
  const editorLayout = useRef<{y: number} | null>(null);
  const sessionFormLayout = useRef<{y: number} | null>(null);
  const detailsLayout = useRef<{y: number} | null>(null);
  const blockInputRefs = useRef(new Map<string, TextInput>());
  const blockLayoutsRef = useRef(
    new Map<string, {y: number; height: number}>(),
  );
  const pendingFocusBlockIdRef = useRef<string | null>(null);
  const pendingFocusShouldScrollEndRef = useRef(true);
  const focusScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const keepAtEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepScrollAtEndRef = useRef(false);
  const keyboardVisibleRef = useRef(false);
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typeSelectionRef = useRef(0);
  const latestDraftRef = useRef<SessionNotesDraftInput | null>(null);
  const draftAutosaveEnabledRef = useRef(true);
  const skipNextDraftEffectRef = useRef(true);
  const startButtonBottom = useRef(
    new Animated.Value(insets.bottom + 20),
  ).current;
  const composerBottom = useRef(
    new Animated.Value(restingComposerBottom),
  ).current;
  const pillAnimations = useRef(
    CAPTURE_KINDS.map(() => new Animated.Value(0)),
  ).current;
  const plusRotation = useRef(new Animated.Value(0)).current;
  const pickerColorAnim = useRef(new Animated.Value(0)).current;
  const actionBarAnim = useRef(new Animated.Value(0)).current;
  const savedShareButtonAnim = useRef(new Animated.Value(0)).current;
  const savedStageAnim = useRef(new Animated.Value(0)).current;
  const savedCheckCircleAnim = useRef(new Animated.Value(0)).current;
  const pageTransitionAnim = useRef(new Animated.Value(1)).current;
  const sessionHeaderAnim = useRef(new Animated.Value(0)).current;
  const sessionFormAnim = useRef(new Animated.Value(0)).current;
  const sessionTypePillAnims = useRef(
    SESSION_NOTE_TYPES.map(() => new Animated.Value(0)),
  ).current;
  const actionButtonAnims = useRef(
    [0, 1, 2, 3].map(() => new Animated.Value(0)),
  ).current;
  const initialStage = [1, 2, 3, 4, 5].includes(
    Number(route?.params?.initialStage),
  )
    ? (Number(route?.params?.initialStage) as 1 | 2 | 3 | 4 | 5)
    : 1;
  const initialReflectionStep =
    typeof route?.params?.initialReflectionStep === 'number'
      ? route.params.initialReflectionStep
      : 0;
  const [stage, setStage] = useState<1 | 2 | 3 | 4 | 5>(initialStage);
  const [returningToSessionSetup, setReturningToSessionSetup] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [showAllStats, setShowAllStats] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [photoSourceOpen, setPhotoSourceOpen] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [focusedInput, setFocusedInput] = useState<string | null>(null);
  const [columnTarget, setColumnTarget] = useState<{
    columnId: string;
    side: 'left' | 'right';
  } | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    blockId: string;
    fromIndex: number;
    targetIndex: number;
    blockHeight: number;
  } | null>(null);
  const [inputLayoutVersion, setInputLayoutVersion] = useState(0);
  const [saved, setSaved] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [draftReady, setDraftReady] = useState(false);
  const [savedReflectionId, setSavedReflectionId] = useState<string | null>(
    null,
  );
  const [sessionNoteType, setSessionNoteType] = useState<SessionNoteType>(() =>
    normalizeSessionNoteType(route?.params?.sessionNoteType),
  );
  const [title, setTitle] = useState('');
  const [mainScripture, setMainScripture] = useState('');
  const [mainScriptureInput, setMainScriptureInput] = useState('');
  const [series, setSeries] = useState('');
  const [part, setPart] = useState('');
  const [speaker, setSpeaker] = useState('');
  const [church, setChurch] = useState('');
  const persistedMetadataRef = useRef<Record<string, any>>({});
  const [blocks, setBlocks] = useState<NoteBlock[]>([]);
  const [notice, setNotice] = useState('');
  const [carry, setCarry] = useState('');
  const [prayer, setPrayer] = useState('');
  const [prayerAnswer, setPrayerAnswer] = useState('');
  const [reflectionStep, setReflectionStep] = useState(initialReflectionStep);
  const [mainScriptureTexts, setMainScriptureTexts] = useState<string[]>([]);
  const [scriptureLoading, setScriptureLoading] = useState(false);
  const [scriptureReaderOpen, setScriptureReaderOpen] = useState(false);
  const [scriptureReaderIndex, setScriptureReaderIndex] = useState(0);
  const [shareComposerOpen, setShareComposerOpen] = useState(false);
  const [shareDropdownOpen, setShareDropdownOpen] = useState(false);
  const [shareComposerText, setShareComposerText] = useState('');
  const [bibleCopyrightOpen, setBibleCopyrightOpen] = useState(false);
  const sessionConfig = useMemo(
    () => getSessionNoteConfig(sessionNoteType),
    [sessionNoteType],
  );
  const mainScriptureRefs = useMemo(
    () =>
      sessionNoteType === 'sermon'
        ? mainScripture
            .split(/[;\n]+/)
            .map(s => s.trim())
            .filter(Boolean)
        : [],
    [mainScripture, sessionNoteType],
  );
  const hasAdditionalDetails = useMemo(
    () =>
      series.trim().length > 0 ||
      church.trim().length > 0 ||
      (sessionNoteType !== 'sermon' && mainScripture.trim().length > 0),
    [series, church, mainScripture, sessionNoteType],
  );
  const handleShareScripture = useCallback(
    (index: number) => {
      const ref = mainScriptureRefs[index];
      const text = mainScriptureTexts[index];
      const message = text
        ? `${text}\n\n— ${ref.toUpperCase()} ${bibleVersion}`
        : `${ref.toUpperCase()} ${bibleVersion}`;
      triggerLightHaptic();
      setShareComposerText(message);
      setShareComposerOpen(true);
    },
    [bibleVersion, mainScriptureRefs, mainScriptureTexts],
  );
  const routeParams = route?.params ?? {};
  const selectedDate = useMemo(
    () =>
      routeParams?.selectedDate
        ? (/^\d{4}-\d{2}-\d{2}$/.test(routeParams.selectedDate)
          ? routeParams.selectedDate
          : toLocalDateString(new Date(routeParams.selectedDate)))
        : toLocalDateString(new Date()),
    [routeParams?.selectedDate],
  );
  const sermonDate = useMemo(
    () => formatSessionNoteHeaderDate(selectedDate),
    [selectedDate],
  );
  const reflectionId = routeParams?.reflectionId ?? null;
  const requestedSessionType = useMemo(
    () => normalizeSessionNoteType(routeParams?.sessionNoteType),
    [routeParams?.sessionNoteType],
  );

  const coverDate = useMemo(() => {
    const [year, month, day] = selectedDate.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    const now = new Date();
    const includeYear = date.getFullYear() !== now.getFullYear();
    const weekdays = [
      'Sunday',
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
    ];
    const months = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];
    let formatted = `${weekdays[date.getDay()]}, ${
      months[date.getMonth()]
    } ${date.getDate()}`;
    if (includeYear) {
      formatted += `, ${date.getFullYear()}`;
    }
    return formatted;
  }, [selectedDate]);

  const resumeDraft = useCallback((draft: SessionNotesDraftInput) => {
    setSavedReflectionId(draft.reflectionId);
    setSessionNoteType(draft.sessionNoteType);
    setTitle(draft.title);
    setMainScripture(draft.mainScripture);
    setMainScriptureInput(draft.mainScriptureInput);
    setSeries(draft.series);
    setPart(draft.part);
    setSpeaker(draft.speaker);
    setChurch(draft.church);
    setBlocks(draft.blocks);
    setNotice(draft.notice);
    setCarry(draft.carry);
    setPrayer(draft.prayer);
    setPrayerAnswer(draft.prayerAnswer);
    setShowDetails(draft.showDetails);
    setStage(draft.stage);
    setReflectionStep(draft.reflectionStep);
  }, []);

  // Load an existing Session Note, its latest incomplete canonical record, or
  // a local editor checkpoint that was created before the user reached Save.
  useEffect(() => {
    let mounted = true;
    draftAutosaveEnabledRef.current = true;
    latestDraftRef.current = null;
    skipNextDraftEffectRef.current = true;
    setDraftReady(false);
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    (async () => {
      try {
        let entry: any = null;
        if (reflectionId) {
          entry = await getLocalReflection(
            reflectionId,
            'sermon',
            selectedDate,
          );
        } else {
          const entries = await getLocalReflections('sermon', selectedDate);
          const matching = entries.filter(
            item => resolveSessionNoteType(item) === requestedSessionType,
          );
          if (matching.length) {
            const latest = matching[matching.length - 1];
            const latestMetadata = latest.metadata || {};
            if (latestMetadata.is_complete === false) {
              entry = latest;
            }
          }
        }
        const resolvedType = entry
          ? resolveSessionNoteType(entry)
          : requestedSessionType;
        const resolvedReflectionId = reflectionId || entry?.id || null;
        const [recordDraft, newDraft] = await Promise.all([
          resolvedReflectionId
            ? loadSessionNotesDraft(
                selectedDate,
                resolvedType,
                resolvedReflectionId,
              )
            : Promise.resolve(null),
          reflectionId
            ? null
            : loadSessionNotesDraft(selectedDate, requestedSessionType),
        ]);
        const latestDraft =
          recordDraft && newDraft
            ? recordDraft.updatedAt >= newDraft.updatedAt
              ? recordDraft
              : newDraft
            : recordDraft || newDraft;
        const draft =
          latestDraft &&
          (!entry || latestDraft.updatedAt > entry.updated_at)
            ? latestDraft
            : null;

        if (!mounted) {
          return;
        }
        // A new draft selected by date has its own photos and metadata.
        if (entry && (!draft || draft.reflectionId === entry.id)) {
          const content =
            typeof entry.content === 'string'
              ? JSON.parse(entry.content)
              : entry.content;
          const metadata = entry.metadata || {};
          const entryType = resolveSessionNoteType(entry);
          const context = getSessionNoteContext(metadata, entryType);

          setSavedReflectionId(entry.id);
          setSessionNoteType(entryType);
          setTitle(entry.title || '');
          persistedMetadataRef.current = metadata;
          setMainScripture(context.topic);
          setSeries(context.event);
          setPart(metadata.part || '');
          setSpeaker(context.person);
          setChurch(context.location);
          setNotice(metadata.notice || '');
          setCarry(metadata.carry || '');
          setPrayer(metadata.prayer || '');
          setPrayerAnswer(metadata.prayer_answer || '');
          setBlocks(content?.blocks || []);
          setShowDetails(false);
        }
        if (draft) {
          if (!draft.reflectionId) {persistedMetadataRef.current = {};}
          resumeDraft(draft);
        }
        setSaved(false);
      } catch (error) {
        console.warn('Error loading local sermon notes:', error);
      } finally {
        if (mounted) {
          setDraftReady(true);
        }
      }
    })();
    return () => {
      mounted = false;
      typeSelectionRef.current++;
    };
  }, [selectedDate, reflectionId, requestedSessionType, resumeDraft]);

  const flushSessionNotesDraft = useCallback(async () => {
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    const pendingDraft = latestDraftRef.current;
    if (!draftAutosaveEnabledRef.current || !pendingDraft) {
      return;
    }
    try {
      await saveSessionNotesDraft(pendingDraft);
    } catch (error) {
      console.warn('Session Notes draft save error:', error);
    }
  }, []);

  useEffect(() => {
    if (!draftReady || !draftAutosaveEnabledRef.current || stage === 5) {
      return;
    }
    if (skipNextDraftEffectRef.current) {
      skipNextDraftEffectRef.current = false;
      return;
    }
    const hasRecoverableContent =
      [
        title,
        mainScripture,
        mainScriptureInput,
        series,
        part,
        speaker,
        church,
        notice,
        carry,
        prayer,
        prayerAnswer,
      ].some(value => value.trim().length > 0) ||
      blocks.some(hasMeaningfulJournalBlock);
    if (!hasRecoverableContent && !savedReflectionId && !reflectionId) {
      latestDraftRef.current = null;
      return;
    }

    latestDraftRef.current = {
      selectedDate,
      reflectionId: savedReflectionId || reflectionId || null,
      sessionNoteType,
      title,
      mainScripture,
      mainScriptureInput,
      series,
      part,
      speaker,
      church,
      blocks,
      notice,
      carry,
      prayer,
      prayerAnswer,
      showDetails,
      stage,
      reflectionStep,
    };
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
    }
    draftSaveTimerRef.current = setTimeout(() => {
      draftSaveTimerRef.current = null;
      flushSessionNotesDraft();
    }, 700);
    return () => {
      if (draftSaveTimerRef.current) {
        clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
    };
  }, [
    blocks,
    carry,
    church,
    draftReady,
    flushSessionNotesDraft,
    mainScripture,
    mainScriptureInput,
    notice,
    part,
    prayer,
    prayerAnswer,
    reflectionId,
    reflectionStep,
    savedReflectionId,
    selectedDate,
    series,
    sessionNoteType,
    showDetails,
    speaker,
    stage,
    title,
  ]);

  useEffect(() => {
    const appStateSubscription = AppState.addEventListener(
      'change',
      nextState => {
        if (nextState === 'inactive' || nextState === 'background') {
          flushSessionNotesDraft();
        }
      },
    );
    return () => {
      appStateSubscription.remove();
      flushSessionNotesDraft();
    };
  }, [flushSessionNotesDraft]);

  const changeSessionNoteType = useCallback(
    async (nextType: SessionNoteType) => {
      const selection = ++typeSelectionRef.current;
      if (!draftReady || nextType === sessionNoteType) {
        return;
      }
      if (!savedReflectionId && !reflectionId) {
        try {
          const existing = await loadSessionNotesDraft(selectedDate, nextType);
          if (selection !== typeSelectionRef.current) {return;}
          if (existing) {
            // Keep both drafts if the user already wrote under the previous type.
            const pending = latestDraftRef.current;
            if (pending) {await saveSessionNotesDraft(pending);}
            if (selection !== typeSelectionRef.current) {return;}
            if (draftSaveTimerRef.current) {
              clearTimeout(draftSaveTimerRef.current);
              draftSaveTimerRef.current = null;
            }
            latestDraftRef.current = null;
            skipNextDraftEffectRef.current = true;
            persistedMetadataRef.current = {};
            resumeDraft(existing);
            return;
          }
        } catch (error) {
          Alert.alert('Could not switch note types', 'Please try again.');
          return;
        }
        if (draftSaveTimerRef.current) {
          clearTimeout(draftSaveTimerRef.current);
          draftSaveTimerRef.current = null;
        }
        latestDraftRef.current = null;
        clearSessionNotesDraft(selectedDate, sessionNoteType).catch(error =>
          console.warn('Session Notes draft cleanup error:', error),
        );
      }
      const currentMetadata = persistedMetadataRef.current;
      const details = {...(currentMetadata.sessionNoteDetails || {})};
      if (sessionNoteType !== 'sermon') {
        details[sessionNoteType] = {
          person: speaker,
          event: series,
          topic: mainScripture,
          location: church,
        };
        persistedMetadataRef.current = {
          ...currentMetadata,
          sessionNoteDetails: details,
        };
      } else {
        persistedMetadataRef.current = {
          ...currentMetadata,
          speaker,
          series,
          main_scripture: mainScripture,
          church,
          part,
          sessionNoteDetails: details,
        };
      }
      const next = getSessionNoteContext(
        persistedMetadataRef.current,
        nextType,
      );
      setSessionNoteType(nextType);
      setSpeaker(next.person);
      setSeries(next.event);
      setMainScripture(next.topic);
      setMainScriptureInput('');
      setChurch(next.location);
      setShowDetails(false);
    },
    [
      church,
      draftReady,
      resumeDraft,
      mainScripture,
      part,
      reflectionId,
      savedReflectionId,
      selectedDate,
      series,
      sessionNoteType,
      speaker,
    ],
  );

  useFocusEffect(
    useCallback(() => {
      setShowTabBar(true);
      setCollapsedTabBarCenterY(null);
      return () => {
        // The pencil tab owns this modal entry point. Reset it for every exit
        // path, including native swipe/back gestures and save-and-close.
        DeviceEventEmitter.emit('pencilAddFlowClosed');
      };
    }, [setShowTabBar, setCollapsedTabBarCenterY]),
  );

  useEffect(() => {
    if (stage !== 2) {
      actionBarAnim.setValue(0);
      actionButtonAnims.forEach(animation => animation.setValue(0));
      return;
    }

    actionBarAnim.setValue(0);
    actionButtonAnims.forEach(animation => animation.setValue(0));
    Animated.spring(actionBarAnim, {
      toValue: 1,
      tension: 80,
      friction: 8,
      useNativeDriver: true,
    }).start();
    actionButtonAnims.forEach((animation, index) => {
      Animated.spring(animation, {
        toValue: 1,
        tension: 80,
        friction: 8,
        delay: (actionButtonAnims.length - 1 - index) * 50,
        useNativeDriver: true,
      }).start();
    });
  }, [actionBarAnim, actionButtonAnims, stage]);

  useEffect(() => {
    pageTransitionAnim.stopAnimation();
    if (stage === 1) {
      pageTransitionAnim.setValue(1);
      return;
    }
    pageTransitionAnim.setValue(0);
    Animated.spring(pageTransitionAnim, {
      toValue: 1,
      tension: 88,
      friction: 11,
      useNativeDriver: true,
    }).start();
  }, [pageTransitionAnim, reflectionStep, stage]);

  const resetSessionTypePills = useCallback(() => {
    [sessionHeaderAnim, ...sessionTypePillAnims, sessionFormAnim].forEach(
      animation => {
        animation.stopAnimation();
        animation.setValue(0);
      },
    );
  }, [sessionFormAnim, sessionHeaderAnim, sessionTypePillAnims]);

  const playSessionTypePills = useCallback(() => {
    Animated.stagger(
      38,
      [sessionHeaderAnim, ...sessionTypePillAnims, sessionFormAnim].map(
        animation =>
          Animated.spring(animation, {
            toValue: 1,
            tension: 90,
            friction: 12,
            useNativeDriver: true,
          }),
      ),
    ).start(({finished}) => {
      if (finished) {
        titleInputRef.current?.focus();
      }
    });
  }, [sessionFormAnim, sessionHeaderAnim, sessionTypePillAnims]);

  // Use the same entrance lifecycle as Heart Journal. The animated opacity is
  // applied to wrapper views below, never to TouchableOpacity itself.
  useFocusEffect(
    useCallback(() => {
      resetSessionTypePills();
      let played = false;
      const playOnce = () => {
        if (played) {
          return;
        }
        played = true;
        playSessionTypePills();
      };
      const unsubscribe = (navigation as any).addListener?.(
        'transitionEnd',
        (event: any) => {
          if (!event?.data?.closing) {
            playOnce();
          }
        },
      );
      const fallback = setTimeout(playOnce, 450);
      return () => {
        clearTimeout(fallback);
        unsubscribe?.();
        [sessionHeaderAnim, ...sessionTypePillAnims, sessionFormAnim].forEach(
          animation => animation.stopAnimation(),
        );
      };
    }, [
      navigation,
      playSessionTypePills,
      resetSessionTypePills,
      sessionFormAnim,
      sessionHeaderAnim,
      sessionTypePillAnims,
    ]),
  );

  useEffect(() => {
    if (stage !== 2 || mainScriptureRefs.length === 0) {
      setMainScriptureTexts([]);
      setScriptureLoading(false);
      return;
    }
    let active = true;
    setScriptureLoading(true);
    setMainScriptureTexts([]);
    Promise.all(
      mainScriptureRefs.map(reference =>
        getScripturePassage(reference, bibleVersion)
          .then(result => formatBibleVerse(result.text))
          .catch(() => ''),
      ),
    )
      .then(texts => {
        if (active) {
          setMainScriptureTexts(texts);
        }
      })
      .finally(() => {
        if (active) {
          setScriptureLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [bibleVersion, isOnline, mainScriptureRefs, stage]);

  useEffect(() => {
    if (stage === 5) {
      savedStageAnim.setValue(0);
      savedShareButtonAnim.setValue(0);
      savedCheckCircleAnim.setValue(0);
      Animated.spring(savedStageAnim, {
        toValue: 1,
        tension: 80,
        friction: 8,
        useNativeDriver: true,
      }).start();
      Animated.spring(savedShareButtonAnim, {
        toValue: 1,
        tension: 80,
        friction: 8,
        delay: 350,
        useNativeDriver: true,
      }).start();
      Animated.spring(savedCheckCircleAnim, {
        toValue: 1,
        tension: 120,
        friction: 7,
        delay: 120,
        useNativeDriver: true,
      }).start();
      triggerMediumHaptic();
    } else {
      savedStageAnim.setValue(0);
      savedShareButtonAnim.setValue(0);
      savedCheckCircleAnim.setValue(0);
    }
  }, [savedCheckCircleAnim, savedShareButtonAnim, savedStageAnim, stage]);

  useEffect(() => {
    if (!keyboardVisibleRef.current) {
      composerBottom.setValue(restingComposerBottom);
    }
  }, [composerBottom, restingComposerBottom]);

  useEffect(() => {
    const showEvent =
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent =
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSubscription = Keyboard.addListener(showEvent, event => {
      const height = event.endCoordinates.height;
      keyboardVisibleRef.current = true;
      if (Platform.OS === 'ios') {
        Keyboard.scheduleLayoutAnimation(event);
      }
      setKeyboardHeight(height);
      startButtonBottom.stopAnimation();
      Animated.spring(startButtonBottom, {
        toValue: insets.bottom + height * 0.93,
        tension: 80,
        friction: 12,
        useNativeDriver: false,
      }).start();
      composerBottom.stopAnimation();
      Animated.spring(composerBottom, {
        toValue: height + 12,
        tension: 80,
        friction: 12,
        useNativeDriver: false,
      }).start();
    });
    const hideSubscription = Keyboard.addListener(hideEvent, event => {
      keyboardVisibleRef.current = false;
      if (Platform.OS === 'ios') {
        Keyboard.scheduleLayoutAnimation(event);
      }
      setKeyboardHeight(0);
      startButtonBottom.stopAnimation();
      Animated.spring(startButtonBottom, {
        toValue: insets.bottom + 20,
        tension: 80,
        friction: 12,
        useNativeDriver: false,
      }).start();
      composerBottom.stopAnimation();
      Animated.spring(composerBottom, {
        toValue: restingComposerBottom,
        tension: 80,
        friction: 12,
        useNativeDriver: false,
      }).start();
    });

    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, [composerBottom, restingComposerBottom]);

  useEffect(() => {
    if (!focusedInput || !scrollRef.current || keyboardHeight === 0) {
      return;
    }
    const layout = inputLayouts.current[focusedInput];
    if (!layout) {
      return;
    }
    const visibleHeight = screenHeight - keyboardHeight;
    const baseY = layout.absolute ? 0 : editorLayout.current?.y || 0;
    const targetY = baseY + layout.y + layout.height - visibleHeight + 80;
    if (targetY > 0) {
      scrollRef.current.scrollTo({y: targetY, animated: true});
    }
  }, [focusedInput, keyboardHeight, screenHeight, inputLayoutVersion]);

  useEffect(() => {
    const blockId = pendingFocusBlockIdRef.current;
    if (!blockId) {
      return;
    }
    const shouldScrollToEnd = pendingFocusShouldScrollEndRef.current;
    pendingFocusBlockIdRef.current = null;

    const frame = requestAnimationFrame(() => {
      blockInputRefs.current.get(blockId)?.focus();
      const layout = blockLayoutsRef.current.get(blockId);
      if (layout && !shouldScrollToEnd) {
        const baseY = editorLayout.current?.y || 0;
        scrollRef.current?.scrollTo({
          y: Math.max(0, baseY + layout.y - 20),
          animated: true,
        });
      } else {
        scrollRef.current?.scrollToEnd({animated: true});
      }
      if (focusScrollTimerRef.current) {
        clearTimeout(focusScrollTimerRef.current);
      }
      focusScrollTimerRef.current = setTimeout(() => {
        blockInputRefs.current.get(blockId)?.focus();
        if (shouldScrollToEnd) {
          scrollRef.current?.scrollToEnd({animated: true});
        }
        focusScrollTimerRef.current = null;
      }, 320);
    });

    return () => cancelAnimationFrame(frame);
  }, [blocks]);

  useEffect(
    () => () => {
      if (focusScrollTimerRef.current) {
        clearTimeout(focusScrollTimerRef.current);
      }
      if (keepAtEndTimerRef.current) {
        clearTimeout(keepAtEndTimerRef.current);
      }
    },
    [],
  );

  const cancelAutomaticScroll = useCallback(() => {
    keepScrollAtEndRef.current = false;
    pendingFocusBlockIdRef.current = null;
    if (keepAtEndTimerRef.current) {
      clearTimeout(keepAtEndTimerRef.current);
      keepAtEndTimerRef.current = null;
    }
    if (focusScrollTimerRef.current) {
      clearTimeout(focusScrollTimerRef.current);
      focusScrollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (stage !== 1) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({y: 0, animated: false});
    });
    return () => cancelAnimationFrame(frame);
  }, [keyboardHeight, stage]);

  const goTo = (next: 1 | 2 | 3 | 4 | 5, withHaptic = true) => {
    if (withHaptic) {
      triggerLightHaptic();
    }
    Keyboard.dismiss();
    cancelAutomaticScroll();
    if (next === 1) {
      setReturningToSessionSetup(true);
      // Page one may be revisited through the in-screen swipe gesture while
      // this navigation screen is already focused. Restore its animated
      // wrappers immediately so the form cannot remain at opacity zero.
      [sessionHeaderAnim, ...sessionTypePillAnims, sessionFormAnim].forEach(
        animation => {
          animation.stopAnimation();
          animation.setValue(1);
        },
      );
    }
    setStage(next);
    scrollRef.current?.scrollTo({y: 0, animated: false});
  };

  const closeSessionNotes = () => {
    triggerLightHaptic();
    Keyboard.dismiss();
    flushSessionNotesDraft();
    DeviceEventEmitter.emit('pencilAddFlowClosed');
    if (route?.params?.openedFromPencil) {
      // Keep Moments mounted while closing. Resetting the whole stack tears
      // down and rebuilds the screen in one frame, which produces a visible
      // flash as the keyboard and pencil-flow state are dismissed.
      (navigation as any).popTo('JournalMoments');
      return;
    }
    if (navigation.canGoBack()) {
      navigation.goBack();
      return;
    }
    navigation.navigate('JournalMoments');
  };

  const deleteSessionNote = () => {
    if (!reflectionId) {
      return;
    }
    triggerLightHaptic();
    Alert.alert(
      `Delete ${sessionConfig.displayLabel.toLowerCase()}?`,
      'This cannot be undone.',
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteLocalReflection(reflectionId, 'sermon', selectedDate);
              draftAutosaveEnabledRef.current = false;
              latestDraftRef.current = null;
              await clearSessionNotesDraft(
                selectedDate,
                sessionNoteType,
                reflectionId,
              ).catch(error =>
                console.warn('Session Notes draft cleanup error:', error),
              );
              DeviceEventEmitter.emit('sermon_saved', {
                reflectionId,
                type: 'deleted',
                selectedDate,
              });
              (navigation as any).popTo('JournalMoments');
            } catch (error) {
              console.warn('Error deleting session note:', error);
              Alert.alert('Could not delete', 'Please try again.');
            }
          },
        },
      ],
    );
  };

  const handleShareJournal = useCallback(async () => {
    triggerLightHaptic();
    try {
      await Share.share({
        message: `I’m using Journal by siFia to capture ${sessionConfig.displayLabel.toLowerCase()}, reflections, and prayer. Join me!`,
        title: 'Share Journal by siFia with friends',
      });
    } catch {
      // cancelled
    }
  }, [sessionConfig]);

  const handleExportPDF = useCallback(async () => {
    triggerLightHaptic();
    try {
      const exportBlocks: NoteBlock[] = [];
      for (const block of prepareJournalBlocksForSave(blocks)) {
        exportBlocks.push(block.kind === 'photo' && block.uri && needsJournalPhotoResolution(block.uri)
          ? {...block, uri: await resolveJournalPhoto(block.uri)} : block);
      }
      const blockHtml = exportBlocks
        .filter(block => !block.parentColumnId)
        .map(block => {
          if (block.kind !== 'column') {
            return sessionBlockToHtml(block);
          }
          const nested = exportBlocks.filter(
            child => child.parentColumnId === block.id,
          );
          const sideHtml = (side: 'left' | 'right') =>
            nested
              .filter(child => child.columnSide === side)
              .map(sessionBlockToHtml)
              .join('');
          return `<div style="display:flex;gap:12px;align-items:flex-start;margin:0 0 16px;"><div style="flex:1;min-width:0;padding:10px;border:1px solid #D9DED9;border-radius:12px;">${sideHtml(
            'left',
          )}</div><div style="flex:1;min-width:0;padding:10px;border:1px solid #D9DED9;border-radius:12px;">${sideHtml(
            'right',
          )}</div></div>`;
        })
        .join('');

      const html = `
        <html>
          <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color:#29342E; padding:24px;">
            <h1 style="font-size:24px; margin-bottom:8px; color:#526A5B;">${(
              title.trim() || sessionConfig.displayLabel
            ).replace(/</g, '&lt;')}</h1>
            <p style="font-size:12px; color:#7A7A7A; margin-bottom:24px;">${coverDate}${
        speaker.trim() ? ` · ${speaker.trim()}` : ''
      }</p>
            ${
              sessionNoteType === 'sermon' && mainScripture
                ? `<p style="font-size:14px; font-style:italic; margin-bottom:24px; color:#526A5B;">${mainScripture.replace(
                    /</g,
                    '&lt;',
                  )}</p>`
                : ''
            }
            ${blockHtml}
            ${
              notice.trim()
                ? `<p style="margin-top:24px; font-size:14px;"><strong>God:</strong> ${notice
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/\n/g, '<br>')}</p>`
                : ''
            }
            ${
              carry.trim()
                ? `<p style="font-size:14px;"><strong>Truth:</strong> ${carry
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/\n/g, '<br>')}</p>`
                : ''
            }
            ${
              prayer.trim()
                ? `<p style="font-size:14px;"><strong>Response:</strong> ${prayer
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/\n/g, '<br>')}</p>`
                : ''
            }
            ${
              prayerAnswer.trim()
                ? `<p style="font-size:14px;"><strong>Prayer:</strong> ${prayerAnswer
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/\n/g, '<br>')}</p>`
                : ''
            }
          </body>
        </html>
      `;

      const file = await generatePDF({
        html,
        fileName: `session-notes-${Date.now()}`,
        width: 595,
        height: 842,
        padding: 20,
        bgColor: '#FFFEFA',
        ...(Platform.OS === 'ios' ? {directory: 'Documents'} : {}),
      });

      const filePath = (file as any).filePath;
      const fileUri = filePath.startsWith('file://')
        ? filePath
        : `file://${filePath}`;

      await RNShare.open({
        url: fileUri,
        type: 'application/pdf',
        title: `Export ${sessionConfig.displayLabel}`,
        filename: `${title.trim() || sessionConfig.displayLabel}.pdf`,
        failOnCancel: false,
      });
    } catch (error) {
      console.warn('Sermon PDF export failed:', error);
      Alert.alert('Could not export PDF', 'Please try again.');
    }
  }, [
    blocks,
    title,
    coverDate,
    speaker,
    mainScripture,
    notice,
    carry,
    prayer,
    prayerAnswer,
    sessionConfig,
    sessionNoteType,
  ]);

  const stageRef = useRef(stage);
  const goToRef = useRef(goTo);
  const reflectionStepRef = useRef(reflectionStep);
  const hasTitleRef = useRef(title.trim().length > 0);
  useEffect(() => {
    stageRef.current = stage;
    goToRef.current = goTo;
    reflectionStepRef.current = reflectionStep;
    hasTitleRef.current = title.trim().length > 0;
  }, [stage, goTo, reflectionStep, title]);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) =>
        Math.abs(g.dx) > 12 && Math.abs(g.dy) < Math.abs(g.dx),
      onPanResponderRelease: (_e, g) => {
        const threshold = 40;
        if (stageRef.current === 5) {
          return;
        }
        if (stageRef.current === 4) {
          if (g.dx < -threshold) {
            if (reflectionStepRef.current < 3) {
              triggerLightHaptic();
              setReflectionStep(reflectionStepRef.current + 1);
              scrollRef.current?.scrollTo({y: 0, animated: true});
            }
          } else if (g.dx > threshold) {
            if (reflectionStepRef.current > 0) {
              triggerLightHaptic();
              setReflectionStep(reflectionStepRef.current - 1);
              scrollRef.current?.scrollTo({y: 0, animated: true});
            } else {
              goToRef.current(3);
            }
          }
        } else if (g.dx < -threshold && stageRef.current < 4) {
          if (stageRef.current === 1 && !hasTitleRef.current) {
            return;
          }
          goToRef.current((stageRef.current + 1) as 1 | 2 | 3 | 4);
        } else if (g.dx > threshold && stageRef.current > 1) {
          goToRef.current((stageRef.current - 1) as 1 | 2 | 3 | 4);
        }
      },
    }),
  ).current;

  const openCapturePicker = (dismissKeyboard = true) => {
    if (dismissKeyboard) {
      Keyboard.dismiss();
    }
    pillAnimations.forEach(animation => {
      animation.stopAnimation();
      animation.setValue(0);
    });
    setShowMore(true);
    setTimeout(() => {
      plusRotation.stopAnimation();
      pickerColorAnim.stopAnimation();
      Animated.parallel([
        Animated.timing(pickerColorAnim, {
          toValue: 1,
          duration: 240,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
        Animated.spring(plusRotation, {
          toValue: 1,
          tension: 90,
          friction: 12,
          useNativeDriver: true,
        }),
        createJournalPickerEntrance(pillAnimations),
      ]).start();
    }, 80);
  };

  const closeCapturePicker = (onComplete?: () => void) => {
    pillAnimations.forEach(animation => animation.stopAnimation());
    plusRotation.stopAnimation();
    pickerColorAnim.stopAnimation();
    Animated.parallel([
      Animated.timing(pickerColorAnim, {
        toValue: 0,
        duration: 240,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: false,
      }),
      Animated.spring(plusRotation, {
        toValue: 0,
        tension: 90,
        friction: 12,
        useNativeDriver: true,
      }),
      Animated.stagger(
        28,
        pillAnimations.map(animation =>
          Animated.timing(animation, {
            toValue: 0,
            duration: 130,
            useNativeDriver: true,
          }),
        ),
      ),
    ]).start(() => {
      setShowMore(false);
      onComplete?.();
    });
  };

  const addBlock = (
    kind: BlockKind,
    extra: Partial<NoteBlock> = {},
    explicitColumnTarget?: {columnId: string; side: 'left' | 'right'} | null,
  ) => {
    triggerLightHaptic();
    const focusedBlock = blocks.find(block => block.id === focusedInput);
    const requestedDestination =
      explicitColumnTarget ||
      (focusedBlock?.parentColumnId && focusedBlock.columnSide
        ? {
            columnId: focusedBlock.parentColumnId,
            side: focusedBlock.columnSide,
          }
        : columnTarget);
    if (requestedDestination && !NOTE_BLOCK_REGISTRY[kind].allowInColumn) {
      return;
    }
    const destination = requestedDestination;
    let insertionAfterId = focusedBlock?.id || null;
    if (destination && focusedBlock?.parentColumnId !== destination.columnId) {
      insertionAfterId = null;
    }
    if (destination && !insertionAfterId) {
      const lastNestedBlock = [...blocks]
        .reverse()
        .find(
          block =>
            block.parentColumnId === destination.columnId &&
            block.columnSide === destination.side,
        );
      insertionAfterId = lastNestedBlock?.id || destination.columnId;
    }
    const insertionIndex = insertionAfterId
      ? blocks.findIndex(block => block.id === insertionAfterId)
      : -1;
    const shouldScrollToEnd =
      insertionIndex < 0 || insertionIndex === blocks.length - 1;
    keepScrollAtEndRef.current = shouldScrollToEnd;
    if (keepAtEndTimerRef.current) {
      clearTimeout(keepAtEndTimerRef.current);
    }
    keepAtEndTimerRef.current = setTimeout(() => {
      keepScrollAtEndRef.current = false;
      keepAtEndTimerRef.current = null;
    }, 600);
    const selectedBlock = {
      ...newBlock(kind),
      ...(destination
        ? {
            parentColumnId: destination.columnId,
            columnSide: destination.side,
          }
        : {}),
      ...extra,
    };
    pendingFocusBlockIdRef.current = selectedBlock.id;
    pendingFocusShouldScrollEndRef.current = shouldScrollToEnd;
    setColumnTarget(kind === 'column' ? null : destination || null);
    setFocusedInput(selectedBlock.id);
    setBlocks(current => {
      const inserted = insertJournalBlock(
        current,
        kind,
        selectedBlock.id,
        insertionAfterId,
      );
      return updateJournalBlock(
        inserted.blocks,
        selectedBlock.id,
        selectedBlock,
      );
    });
  };

  const handleDragBlockStart = (blockId: string) => {
    const fromIndex = blocks.findIndex(block => block.id === blockId);
    const layout = blockLayoutsRef.current.get(blockId);
    if (fromIndex < 0 || !layout) {
      return;
    }
    setDragPreview({
      blockId,
      fromIndex,
      targetIndex: fromIndex,
      blockHeight: layout.height,
    });
  };

  const handleDragBlockMove = (blockId: string, deltaY: number) => {
    const targetIndex = resolveJournalBlockDropIndex(
      blocks,
      blockLayoutsRef.current,
      blockId,
      deltaY,
    );
    setDragPreview(current =>
      !current ||
      current.blockId !== blockId ||
      current.targetIndex === targetIndex
        ? current
        : {...current, targetIndex},
    );
  };

  const handleDragBlock = (blockId: string, deltaY: number) => {
    const targetIndex = resolveJournalBlockDropIndex(
      blocks,
      blockLayoutsRef.current,
      blockId,
      deltaY,
    );
    setDragPreview(null);
    const nextBlocks = reorderJournalBlock(blocks, blockId, targetIndex);
    if (nextBlocks !== blocks) {
      triggerLightHaptic();
      setFocusedInput(blockId);
      setBlocks(nextBlocks);
    }
  };

  const selectCaptureKind = async (kind: (typeof CAPTURE_KINDS)[number]) => {
    if (kind === 'photo') {
      setPhotoSourceOpen(true);
      closeCapturePicker();
      return;
    }
    closeCapturePicker(() => addBlock(kind));
  };

  const insertActionAfter = (index: number) => {
    const sourceBlock = blocks[index];
    const block = {
      ...newBlock('action'),
      ...(sourceBlock?.parentColumnId && sourceBlock.columnSide
        ? {
            parentColumnId: sourceBlock.parentColumnId,
            columnSide: sourceBlock.columnSide,
          }
        : {}),
    };
    const nextBlocks = [...blocks];
    nextBlocks.splice(index + 1, 0, block);
    pendingFocusBlockIdRef.current = block.id;
    pendingFocusShouldScrollEndRef.current = index === blocks.length - 1;
    if (block.parentColumnId && block.columnSide) {
      setColumnTarget({
        columnId: block.parentColumnId,
        side: block.columnSide,
      });
    }
    setFocusedInput(block.id);
    setBlocks(nextBlocks);
  };

  const runAfterClosingPicker = (action: () => void) => {
    if (showMore) {
      closeCapturePicker(action);
    } else {
      action();
    }
  };

  const removeBlock = (id: string, withHaptic = true, keepKeyboard = true) => {
    if (withHaptic) {
      triggerMediumHaptic();
    }
    const remainingBlocks = removeJournalBlock(blocks, id);
    const remainingEditableBlock = [...remainingBlocks]
      .reverse()
      .find(item => item.kind !== 'section');
    const shouldKeepKeyboard =
      keepKeyboard && remainingBlocks.length > 0 && keyboardVisibleRef.current;
    setBlocks(remainingBlocks);
    if (shouldKeepKeyboard && remainingEditableBlock) {
      requestAnimationFrame(() => {
        blockInputRefs.current.get(remainingEditableBlock.id)?.focus();
      });
    }
  };

  const updateBlock = (
    id: string,
    field:
      | 'text'
      | 'secondary'
      | 'note'
      | 'reference'
      | 'englishWord'
      | 'meaning'
      | 'origin',
    value: string,
  ) => {
    setBlocks(current => updateJournalBlock(current, id, {[field]: value}));
  };

  const updateHistory = (
    id: string,
    changes: Partial<Pick<NoteBlock, 'historyTypes' | 'eraPeriod'>>,
  ) => {
    setBlocks(current =>
      current.map(block => (block.id === id ? {...block, ...changes} : block)),
    );
  };

  const updateLanguage = (
    id: string,
    changes: Partial<Pick<NoteBlock, 'languageKind' | 'languageDetails'>>,
  ) => {
    setBlocks(current =>
      current.map(block => (block.id === id ? {...block, ...changes} : block)),
    );
  };

  const updateBlockScripture = (
    id: string,
    result: ScriptureReaderResult | null,
  ) => {
    if (result) {
      keepScrollAtEndRef.current = true;
      if (keepAtEndTimerRef.current) {
        clearTimeout(keepAtEndTimerRef.current);
      }
      keepAtEndTimerRef.current = setTimeout(() => {
        keepScrollAtEndRef.current = false;
        keepAtEndTimerRef.current = null;
      }, 700);
    }
    setBlocks(current =>
      current.map(block =>
        block.id === id
          ? {
              ...block,
              scriptureText: result?.text,
              scriptureReference: result?.reference,
              scriptureVersion: result?.version,
            }
          : block,
      ),
    );
  };

  const startOutlineSection = (point: string) => {
    if (!point.trim()) {
      return;
    }
    triggerLightHaptic();
    setBlocks(current => [
      ...current,
      {
        ...newBlock('section'),
        text: point.trim(),
        sectionSource: 'outline',
      },
    ]);
    setTimeout(() => scrollRef.current?.scrollToEnd({animated: true}), 60);
  };

  const hasBlockContent = (block: NoteBlock) =>
    hasMeaningfulJournalBlock(block);

  const summary = useMemo(
    () =>
      Object.entries(BLOCKS)
        .map(([kind, config]) => {
          const blockCount = blocks.filter(
            block => block.kind === kind && hasBlockContent(block),
          ).length;
          const mainCount = kind === 'scripture' ? mainScriptureRefs.length : 0;
          return {kind, label: config.label, count: blockCount + mainCount};
        })
        .filter(item => item.count > 0),
    [blocks, mainScriptureRefs],
  );

  const coverFirstQuote = useMemo(
    () =>
      blocks.find(block => block.kind === 'quote' && block.text.trim())?.text,
    [blocks],
  );

  const saveSermon = async (markComplete = true): Promise<boolean> => {
    if (isSaving) {
      return false;
    }
    setIsSaving(true);
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    const draftAtSaveStart = latestDraftRef.current;
    const draftReflectionIdAtStart =
      savedReflectionId || reflectionId || null;
    const meaningfulBlocks = prepareJournalBlocksForSave(blocks);
    if (!title.trim() && meaningfulBlocks.length === 0) {
      setIsSaving(false);
      flushSessionNotesDraft();
      Alert.alert(
        'Nothing to save',
        `Add a ${sessionConfig.titleLabel.toLowerCase()} or a note first.`,
      );
      return false;
    }
    try {
      const pendingMainScriptureInput = mainScriptureInput.trim();
      const mainScriptureForSave = pendingMainScriptureInput
        ? (mainScripture ? mainScripture + '; ' : '') +
          pendingMainScriptureInput
        : mainScripture;
      setMainScripture(mainScriptureForSave);
      setMainScriptureInput('');
      const content = JSON.stringify({
        format: 'sermon_notes_v1',
        blocks: meaningfulBlocks,
      });
      const previousMetadata = persistedMetadataRef.current;
      const sessionNoteDetails = {
        ...(previousMetadata.sessionNoteDetails || {}),
      };
      if (sessionNoteType !== 'sermon') {
        sessionNoteDetails[sessionNoteType] = {
          person: speaker.trim(),
          event: series.trim(),
          topic: mainScriptureForSave.trim(),
          location: church.trim(),
        };
      }
      const metadata = {
        ...previousMetadata,
        ...(sessionNoteType === 'sermon'
          ? {
              main_scripture: mainScriptureForSave.trim(),
              series: series.trim(),
              part: part.trim(),
              speaker: speaker.trim(),
              church: church.trim(),
            }
          : {}),
        notice: notice.trim(),
        carry: carry.trim(),
        prayer: prayer.trim(),
        prayer_answer: prayerAnswer.trim(),
        is_complete: markComplete,
        sessionNoteType,
        sessionNoteDetails,
      };
      persistedMetadataRef.current = metadata;

      const fallbackTitle =
        title.trim() || sessionNoteTypeLabel(sessionNoteType);
      let persistedReflectionId = savedReflectionId;
      const practiceOwner = __DEV__ && user && isSavedNotePracticeAccount(user) ? user.id : null;
      let queueFailed = false;
      const preparePracticeBackup = async (next: LocalReflectionEntry) => {
        if (!practiceOwner) return;
        try {
          const queue = await import('../dev/savedNoteEditQueue');
          if (next.version === 1) await queue.prepareNewSavedNote(practiceOwner, next);
          else await queue.prepareSavedNoteEdit(practiceOwner, next);
        } catch {
          queueFailed = true;
        }
      };
      const existing = savedReflectionId
        ? await getLocalReflection(savedReflectionId, 'sermon', selectedDate)
        : null;
      let savedNote: LocalReflectionEntry;
      if (existing) {
        const edit = {...existing, title: fallbackTitle, content, metadata};
        savedNote = practiceOwner ? await updateLocalReflection(edit, preparePracticeBackup) : await updateLocalReflection(edit);
      } else {
        const draft = {title: fallbackTitle, content, type: 'sermon', source: 'sermon_notes',
          tags: ['sermon'], selected_date: selectedDate, metadata};
        savedNote = practiceOwner ? await createLocalReflection(draft, preparePracticeBackup) : await createLocalReflection(draft);
      }
      if (queueFailed) Alert.alert('Saved on this device', 'Open Journal Cloud to back up this note manually.');
      setSavedReflectionId(savedNote.id);
      persistedReflectionId = savedNote.id;
      if (markComplete) {
        draftAutosaveEnabledRef.current = false;
        latestDraftRef.current = null;
      } else if (latestDraftRef.current === draftAtSaveStart) {
        latestDraftRef.current = null;
      }
      const draftCleanupTasks: Promise<void>[] = [
        clearSessionNotesDraft(
          selectedDate,
          sessionNoteType,
          draftReflectionIdAtStart,
        ),
      ];
      if (
        persistedReflectionId &&
        persistedReflectionId !== draftReflectionIdAtStart
      ) {
        draftCleanupTasks.push(
          clearSessionNotesDraft(
            selectedDate,
            sessionNoteType,
            persistedReflectionId,
          ),
        );
      }
      await Promise.all(draftCleanupTasks).catch(error =>
        console.warn('Session Notes draft cleanup error:', error),
      );
      if (markComplete) {
        setSaved(true);
      }
      DeviceEventEmitter.emit('sermon_saved');
      if (markComplete && previousMetadata.is_complete !== true) {
        try {
          DeviceEventEmitter.emit(FAITHFUL_RHYTHM_UPDATED, {
            rhythm: 'heart_journal',
            selectedDate,
          });

          const [selectedYear, selectedMonth, selectedDay] = selectedDate
            .split('-')
            .map(Number);
          const completedDate = new Date(
            selectedYear,
            selectedMonth - 1,
            selectedDay,
          );
          const isSundaySermon =
            sessionNoteType === 'sermon' && completedDate.getDay() === 0;
          const sermonRhythm = isSundaySermon
            ? (
                await getFaithfulRhythmsSnapshot(
                  preferences?.weekStart || 'monday',
                  completedDate,
                )
              ).session_notes
            : null;
          const completedEverySundayThisMonth = Boolean(
            sermonRhythm?.days.length &&
              sermonRhythm.days.every(day => day.status === 'complete'),
          );

          if (
            completedEverySundayThisMonth &&
            (await claimFaithfulRhythmCelebration(
              'session_notes',
              selectedDate,
              preferences?.weekStart || 'monday',
            ))
          ) {
            navigation.navigate('StreakPlan', {
              rhythm: 'session_notes',
              source: 'sunday_sermon_month_complete',
              returnTo: 'moments',
            });
          } else if (
            await claimFaithfulRhythmCelebration('heart_journal', selectedDate)
          ) {
            navigation.navigate('StreakPlan', {
              rhythm: 'heart_journal',
              source: 'session_notes_complete',
              returnTo: 'moments',
            });
          }
        } catch (rhythmError) {
          console.error(
            'Failed to update faithful rhythms after saving Session Notes:',
            rhythmError,
          );
        }
      }
      setIsSaving(false);
      return true;
    } catch (error) {
      console.error('Error saving sermon notes locally:', error);
      setIsSaving(false);
      flushSessionNotesDraft();
      Alert.alert(
        'Could not save',
        `Your ${sessionConfig.displayLabel.toLowerCase()} could not be saved. Please try again.`,
      );
      return false;
    }
  };

  const renderBlock = (block: NoteBlock, blockIndex: number) => {
    if (block.kind === 'column') {
      const nestedBlocks = blocks.filter(
        item => item.parentColumnId === block.id,
      );
      const renderNestedBlock = (nestedBlock: NoteBlock) => (
        <View
          key={nestedBlock.id}
          onTouchStart={() => {
            setFocusedInput(nestedBlock.id);
            if (nestedBlock.columnSide) {
              setColumnTarget({
                columnId: block.id,
                side: nestedBlock.columnSide,
              });
            }
          }}>
          {renderBlock(
            nestedBlock,
            blocks.findIndex(item => item.id === nestedBlock.id),
          )}
        </View>
      );
      return (
        <JournalColumnBlock
          key={block.id}
          leftBlocks={nestedBlocks.filter(item => item.columnSide === 'left')}
          rightBlocks={nestedBlocks.filter(item => item.columnSide === 'right')}
          activeSide={
            columnTarget?.columnId === block.id ? columnTarget.side : null
          }
          renderBlock={renderNestedBlock}
          onSelectSide={side => {
            setFocusedInput(block.id);
            setColumnTarget({columnId: block.id, side});
          }}
          onDelete={() =>
            setBlocks(current =>
              current.filter(
                item =>
                  item.id !== block.id && item.parentColumnId !== block.id,
              ),
            )
          }
        />
      );
    }
    if (
      ['list', 'special', 'inline', 'plain', 'table', 'advanced'].includes(
        NOTE_BLOCK_REGISTRY[block.kind].renderMode,
      )
    ) {
      const focusBlock = () => setFocusedInput(block.id);
      return (
        <JournalBlockEditor
          key={block.id}
          block={block}
          styles={styles}
          registerInput={input => {
            if (input) blockInputRefs.current.set(block.id, input);
            else blockInputRefs.current.delete(block.id);
          }}
          onChange={changes =>
            setBlocks(current =>
              current.map(item =>
                item.id === block.id ? {...item, ...changes} : item,
              ),
            )
          }
          onDelete={keepKeyboard =>
            removeBlock(block.id, false, keepKeyboard ?? true)
          }
          onFocus={focusBlock}
          bibleVersion={bibleVersion}
          onCreateSection={startOutlineSection}
          onCreateNextAction={
            block.kind === 'action'
              ? () => insertActionAfter(blockIndex)
              : undefined
          }
          onLayout={({y, height}) => {
            inputLayouts.current[block.id] = {y, height};
          }}
          renderScripture={
            block.kind === 'scripture'
              ? () => (
                  <ScriptureLookupInput
                    value={block.text}
                    placeholder={BLOCKS.scripture.placeholder}
                    version={bibleVersion}
                    style={styles.captureInput}
                    registerInput={input => {
                      if (input) blockInputRefs.current.set(block.id, input);
                      else blockInputRefs.current.delete(block.id);
                    }}
                    onChange={value => updateBlock(block.id, 'text', value)}
                    onResolved={result =>
                      updateBlockScripture(block.id, result)
                    }
                    onFocus={focusBlock}
                  />
                )
              : undefined
          }
        />
      );
    }
    const config = BLOCKS[block.kind];
    const linkUrl = block.kind === 'link' ? normalizeLink(block.text) : null;
    const selectedHistoryTypes = block.historyTypes || [];
    const selectedLanguageDetails = block.languageDetails || [];
    const focusBlock = () => setFocusedInput(block.id);
    return (
      <NoteBlockFrame
        key={block.id}
        kind={block.kind}
        tone="default"
        onDelete={() => removeBlock(block.id)}
        onLayout={({y, height}) => {
          inputLayouts.current[block.id] = {y, height};
        }}>
        {block.kind === 'scripture' ? (
          <ScriptureLookupInput
            value={block.text}
            placeholder={config.placeholder}
            version={bibleVersion}
            style={styles.captureInput}
            registerInput={input => {
              if (input) {
                blockInputRefs.current.set(block.id, input);
              } else {
                blockInputRefs.current.delete(block.id);
              }
            }}
            onChange={value => updateBlock(block.id, 'text', value)}
            onResolved={result => updateBlockScripture(block.id, result)}
            onFocus={focusBlock}
          />
        ) : block.kind !== 'history' ? (
          <JournalTextInput
            themed
            accentColor={Colors.sage}
            ref={input => {
              if (input) {
                blockInputRefs.current.set(block.id, input);
              } else {
                blockInputRefs.current.delete(block.id);
              }
            }}
            style={[
              styles.captureInput,
              (block.kind === 'quote' || block.kind === 'prayer') &&
                styles.serifInput,
              block.kind === 'character' && styles.characterName,
            ]}
            multiline={block.kind !== 'link' && block.kind !== 'character'}
            placeholder={config.placeholder}
            placeholderTextColor={Colors.textGray}
            value={block.text}
            onChangeText={value => updateBlock(block.id, 'text', value)}
            onFocus={focusBlock}
            keyboardType={block.kind === 'link' ? 'url' : 'default'}
            autoCapitalize={block.kind === 'link' ? 'none' : 'sentences'}
            autoCorrect={block.kind !== 'link'}
          />
        ) : null}
        {block.kind === 'reflection_question' && (
          <>
            <ThemedText
              weight="bold"
              style={[styles.detailLabel, {marginTop: 12}]}>
              ANSWER
            </ThemedText>
            <JournalTextInput
              themed
              accentColor={Colors.sage}
              style={styles.captureInput}
              placeholder="Type your reflection..."
              placeholderTextColor={Colors.textGray}
              value={block.note || ''}
              onChangeText={value => updateBlock(block.id, 'note', value)}
              onFocus={focusBlock}
              multiline
              autoCapitalize="sentences"
              autoCorrect
            />
          </>
        )}
        {block.kind === 'link' && linkUrl && (
          <TouchableOpacity
            accessibilityRole="link"
            accessibilityLabel={`Open ${block.text.trim()}`}
            style={styles.openLink}
            onPress={() => {
              triggerLightHaptic();
              Linking.openURL(linkUrl).catch(() => {
                Alert.alert('Could not open link', 'Please check the address.');
              });
            }}>
            <Ionicons name="open-outline" size={15} color={Colors.sage} />
            <ThemedText weight="bold" style={styles.openLinkText}>
              Open link
            </ThemedText>
          </TouchableOpacity>
        )}
        {(block.kind === 'quote' ||
          block.kind === 'song' ||
          block.kind === 'book') && (
          <JournalTextInput
            themed
            accentColor={Colors.sage}
            style={styles.secondaryInput}
            placeholder={
              block.kind === 'song'
                ? '— Artist / Worship Team'
                : block.kind === 'book'
                ? '— Author'
                : '— Speaker / Author'
            }
            placeholderTextColor={Colors.textGray}
            value={block.secondary || ''}
            onChangeText={value =>
              updateBlock(
                block.id,
                'secondary',
                (block.kind === 'quote' ||
                  block.kind === 'book' ||
                  block.kind === 'song') &&
                  value &&
                  !value.startsWith('—')
                  ? `— ${value}`
                  : value,
              )
            }
            onFocus={focusBlock}
          />
        )}
        {block.kind === 'character' && (
          <JournalTextInput
            themed
            accentColor={Colors.sage}
            style={[styles.captureInput, styles.characterReflection]}
            multiline
            placeholder="What stood out about this person?"
            placeholderTextColor={Colors.textGray}
            value={block.note || ''}
            onChangeText={value => updateBlock(block.id, 'note', value)}
            onFocus={focusBlock}
          />
        )}
        {block.kind === 'character' && (
          <ScriptureLookupInput
            value={block.secondary || ''}
            placeholder="Search related Scripture"
            version={bibleVersion}
            style={[styles.secondaryInput, styles.characterScripture]}
            onChange={value => updateBlock(block.id, 'secondary', value)}
            onResolved={result => updateBlockScripture(block.id, result)}
            onFocus={focusBlock}
          />
        )}
        {block.kind === 'language' && (
          <>
            <View style={styles.languageKindChoices}>
              {(['hebrew', 'greek', 'aramaic', 'latin'] as const).map(
                option => (
                  <TouchableOpacity
                    key={option}
                    style={[
                      styles.languageKindChoice,
                      block.languageKind === option &&
                        styles.languageKindChoiceActive,
                    ]}
                    onPress={() =>
                      updateLanguage(block.id, {languageKind: option})
                    }>
                    <ThemedText
                      weight="bold"
                      style={[
                        styles.languageKindText,
                        block.languageKind === option &&
                          styles.languageKindTextActive,
                      ]}>
                      {option === 'hebrew'
                        ? 'א Hebrew'
                        : option === 'greek'
                        ? 'α Greek'
                        : option === 'aramaic'
                        ? '𐡀 Aramaic'
                        : 'L Latin'}
                    </ThemedText>
                  </TouchableOpacity>
                ),
              )}
            </View>
            <JournalTextInput
              themed
              accentColor={Colors.sage}
              style={[styles.captureInput, styles.characterNote]}
              placeholder="English word or phrase used in the verse"
              placeholderTextColor={Colors.textGray}
              value={block.englishWord || ''}
              onChangeText={value =>
                updateBlock(block.id, 'englishWord', value)
              }
              onFocus={focusBlock}
            />
            <View style={styles.historyChoices}>
              {(
                ['meaning', 'transliteration', 'origin', 'scripture'] as const
              ).map(option => (
                <TouchableOpacity
                  key={option}
                  style={[
                    styles.historyChoice,
                    selectedLanguageDetails.includes(option) &&
                      styles.historyChoiceActive,
                  ]}
                  onPress={() =>
                    updateLanguage(block.id, {
                      languageDetails: selectedLanguageDetails.includes(option)
                        ? selectedLanguageDetails.filter(
                            item => item !== option,
                          )
                        : [...selectedLanguageDetails, option],
                    })
                  }>
                  <ThemedText
                    weight="bold"
                    style={[
                      styles.historyChoiceText,
                      selectedLanguageDetails.includes(option) &&
                        styles.historyChoiceTextActive,
                    ]}>
                    {option === 'origin'
                      ? 'Word Origin'
                      : option[0].toUpperCase() + option.slice(1)}
                  </ThemedText>
                </TouchableOpacity>
              ))}
            </View>
            {selectedLanguageDetails.includes('meaning') && (
              <JournalTextInput
                themed
                accentColor={Colors.sage}
                style={[styles.captureInput, styles.characterNote]}
                multiline
                placeholder="What does this word mean here?"
                placeholderTextColor={Colors.textGray}
                value={block.meaning || ''}
                onChangeText={value => updateBlock(block.id, 'meaning', value)}
                onFocus={focusBlock}
              />
            )}
            {selectedLanguageDetails.includes('transliteration') && (
              <JournalTextInput
                themed
                accentColor={Colors.sage}
                style={styles.secondaryInput}
                placeholder="Transliteration / pronunciation"
                placeholderTextColor={Colors.textGray}
                value={block.secondary || ''}
                onChangeText={value =>
                  updateBlock(block.id, 'secondary', value)
                }
                onFocus={focusBlock}
              />
            )}
            {selectedLanguageDetails.includes('origin') && (
              <JournalTextInput
                themed
                accentColor={Colors.sage}
                style={[styles.captureInput, styles.characterNote]}
                multiline
                placeholder="Where does this word come from?"
                placeholderTextColor={Colors.textGray}
                value={block.origin || ''}
                onChangeText={value => updateBlock(block.id, 'origin', value)}
                onFocus={focusBlock}
              />
            )}
            {selectedLanguageDetails.includes('scripture') && (
              <ScriptureLookupInput
                value={block.reference || ''}
                placeholder="Search related Scripture"
                version={bibleVersion}
                style={styles.secondaryInput}
                onChange={value => updateBlock(block.id, 'reference', value)}
                onResolved={result => updateBlockScripture(block.id, result)}
                onFocus={focusBlock}
              />
            )}
          </>
        )}
        {block.kind === 'history' && (
          <>
            <View style={styles.historyChoices}>
              {(['era', 'place', 'culture', 'custom', 'politics'] as const).map(
                option => (
                  <TouchableOpacity
                    key={option}
                    style={[
                      styles.historyChoice,
                      selectedHistoryTypes.includes(option) &&
                        styles.historyChoiceActive,
                    ]}
                    onPress={() =>
                      updateHistory(block.id, {
                        historyTypes: selectedHistoryTypes.includes(option)
                          ? selectedHistoryTypes.filter(item => item !== option)
                          : [...selectedHistoryTypes, option],
                      })
                    }>
                    <ThemedText
                      weight="bold"
                      style={[
                        styles.historyChoiceText,
                        selectedHistoryTypes.includes(option) &&
                          styles.historyChoiceTextActive,
                      ]}>
                      {option[0].toUpperCase() + option.slice(1)}
                    </ThemedText>
                  </TouchableOpacity>
                ),
              )}
            </View>
            {selectedHistoryTypes.includes('era') && (
              <View style={styles.historyDetailRow}>
                <JournalTextInput
                  themed
                  accentColor={Colors.sage}
                  ref={input => {
                    if (input) {
                      blockInputRefs.current.set(block.id, input);
                    } else {
                      blockInputRefs.current.delete(block.id);
                    }
                  }}
                  style={[styles.secondaryInput, styles.historyDetailInput]}
                  placeholder="Year or period"
                  placeholderTextColor={Colors.textGray}
                  value={block.secondary || ''}
                  onChangeText={value =>
                    updateBlock(block.id, 'secondary', value)
                  }
                  onFocus={focusBlock}
                />
                {(['BC', 'AD'] as const).map(period => (
                  <TouchableOpacity
                    key={period}
                    style={[
                      styles.eraChoice,
                      block.eraPeriod === period && styles.eraChoiceActive,
                    ]}
                    onPress={() =>
                      updateHistory(block.id, {eraPeriod: period})
                    }>
                    <ThemedText
                      weight="bold"
                      style={[
                        styles.eraChoiceText,
                        block.eraPeriod === period &&
                          styles.eraChoiceTextActive,
                      ]}>
                      {period}
                    </ThemedText>
                  </TouchableOpacity>
                ))}
              </View>
            )}
            {selectedHistoryTypes.includes('place') && (
              <View style={styles.historyDetailRow}>
                <Ionicons
                  name="location-outline"
                  size={17}
                  color={Colors.sage}
                />
                <JournalTextInput
                  themed
                  accentColor={Colors.sage}
                  ref={input => {
                    if (input) {
                      blockInputRefs.current.set(block.id, input);
                    } else {
                      blockInputRefs.current.delete(block.id);
                    }
                  }}
                  style={[styles.secondaryInput, styles.historyDetailInput]}
                  placeholder="Ephesus or modern-day Turkey"
                  placeholderTextColor={Colors.textGray}
                  value={block.secondary || ''}
                  onChangeText={value =>
                    updateBlock(block.id, 'secondary', value)
                  }
                  onFocus={focusBlock}
                />
              </View>
            )}
            <JournalTextInput
              themed
              accentColor={Colors.sage}
              style={[styles.captureInput, styles.characterNote]}
              multiline
              placeholder={
                selectedHistoryTypes.length !== 1
                  ? 'What background helps explain this passage?'
                  : selectedHistoryTypes.includes('era')
                  ? 'What was happening during this period?'
                  : selectedHistoryTypes.includes('place')
                  ? 'Why does this location matter?'
                  : selectedHistoryTypes.includes('culture')
                  ? 'What cultural detail explains the message?'
                  : selectedHistoryTypes.includes('custom')
                  ? 'What ancient custom should you remember?'
                  : 'What political or social setting matters?'
              }
              placeholderTextColor={Colors.textGray}
              value={block.note || ''}
              onChangeText={value => updateBlock(block.id, 'note', value)}
              onFocus={focusBlock}
            />
            <ScriptureLookupInput
              value={block.reference || ''}
              placeholder="Search related Scripture"
              version={bibleVersion}
              style={styles.secondaryInput}
              onChange={value => updateBlock(block.id, 'reference', value)}
              onResolved={result => updateBlockScripture(block.id, result)}
              onFocus={focusBlock}
            />
          </>
        )}
      </NoteBlockFrame>
    );
  };

  return (
    <SafeAreaView
      ref={screenRef}
      style={styles.safeArea}
      edges={['left', 'right']}
      onLayout={() => {
        screenRef.current?.measureInWindow((_x, y, _width, height) =>
          setScreenBottomY(y + height),
        );
      }}>
      <StatusBar
        hidden
        barStyle="dark-content"
        backgroundColor={Colors.lightBackground}
      />
      {stage !== 5 && (
        <>
          {reflectionId ? (
            <TouchableOpacity
              style={[styles.deleteButton, {top: insets.top + 8}]}
              onPress={deleteSessionNote}
              activeOpacity={0.7}
              hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}
              accessibilityRole="button"
              accessibilityLabel={`Delete ${sessionConfig.displayLabel.toLowerCase()}`}>
              <Trash2 size={18} color={Colors.textGray} />
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={[styles.closeButton, {top: insets.top + 8}]}
            onPress={closeSessionNotes}
            activeOpacity={0.7}
            hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}
            accessibilityRole="button"
            accessibilityLabel={`Close ${sessionConfig.displayLabel.toLowerCase()}`}>
            <Ionicons name="close" size={17} color={Colors.sage} />
          </TouchableOpacity>
        </>
      )}
      {stage === 5 && (
        <>
          <Animated.View
            style={[
              styles.shareButton,
              {top: insets.top + 8},
              {
                opacity: savedShareButtonAnim,
                transform: [
                  {
                    scale: savedShareButtonAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.4, 1],
                    }),
                  },
                ],
              },
            ]}>
            <TouchableOpacity
              style={styles.shareButtonPressable}
              onPress={() => {
                triggerLightHaptic();
                setShareDropdownOpen(true);
              }}
              activeOpacity={0.7}
              hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}
              accessibilityRole="button"
              accessibilityLabel={`Share ${sessionConfig.displayLabel.toLowerCase()}`}>
              <Ionicons
                name="paper-plane-outline"
                size={17}
                color={Colors.sage}
              />
            </TouchableOpacity>
          </Animated.View>
          <Animated.View
            style={[
              styles.editButton,
              {top: insets.top + 8},
              {
                opacity: savedShareButtonAnim,
                transform: [
                  {
                    scale: savedShareButtonAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.4, 1],
                    }),
                  },
                ],
              },
            ]}>
            <TouchableOpacity
              style={styles.shareButtonPressable}
              onPress={() => goTo(1)}
              activeOpacity={0.7}
              hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}
              accessibilityRole="button"
              accessibilityLabel={`Edit ${sessionConfig.displayLabel.toLowerCase()}`}>
              <Pencil size={17} color={Colors.sage} strokeWidth={1.8} />
            </TouchableOpacity>
          </Animated.View>
        </>
      )}
      <Animated.View
        style={[
          {flex: 1},
          {
            // Keep the native animation attached across stages. Switching
            // to static opacity after resetting the native value to zero
            // can leave the entire setup page invisible on return.
            opacity: pageTransitionAnim.interpolate({
              inputRange: [0, 0.35, 1],
              outputRange: [0, 1, 1],
              extrapolate: 'clamp',
            }),
            transform: [
              {
                translateY: pageTransitionAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [14, 0],
                }),
              },
              {
                scale: pageTransitionAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.99, 1],
                }),
              },
            ],
          },
        ]}
        {...panResponder.panHandlers}>
        <ScrollView
          ref={scrollRef}
          style={{flex: 1}}
          contentContainerStyle={[
            styles.content,
            {
              paddingTop: stage === 5 ? insets.top : insets.top + 36,
              paddingBottom:
                stage === 5
                  ? insets.bottom
                  : insets.bottom +
                    28 +
                    (stage === 1 && keyboardHeight > 0
                      ? keyboardHeight + 48
                      : 0),
            },
            stage === 2 && {
              paddingBottom: blocks.length
                ? (keyboardHeight > 0
                    ? keyboardHeight
                    : restingComposerBottom) + 80
                : insets.bottom + 28,
            },
            stage === 4 && {
              paddingBottom:
                keyboardHeight > 0 ? keyboardHeight + 100 : insets.bottom + 80,
            },
            stage === 5 && {
              justifyContent: 'center' as const,
            },
          ]}
          keyboardShouldPersistTaps="always"
          showsVerticalScrollIndicator={false}
          onScrollBeginDrag={cancelAutomaticScroll}
          onContentSizeChange={() => {
            if (keepScrollAtEndRef.current) {
              keepScrollAtEndRef.current = false;
              if (keepAtEndTimerRef.current) {
                clearTimeout(keepAtEndTimerRef.current);
                keepAtEndTimerRef.current = null;
              }
              scrollRef.current?.scrollToEnd({animated: true});
            }
          }}>
          {stage === 1 && (
            <>
              <Animated.View
                style={[
                  styles.heroHeader,
                  !returningToSessionSetup && {
                    opacity: sessionHeaderAnim,
                    transform: [
                      {
                        translateY: sessionHeaderAnim.interpolate({
                          inputRange: [0, 1],
                          outputRange: [12, 0],
                        }),
                      },
                      {
                        scale: sessionHeaderAnim.interpolate({
                          inputRange: [0, 1],
                          outputRange: [0.96, 1],
                        }),
                      },
                    ],
                  },
                ]}>
                <View style={styles.heroEyebrowRow}>
                  <Ionicons
                    name="reader-outline"
                    size={16}
                    color={Colors.sage}
                  />
                  <ThemedText weight="semiBold" style={styles.heroEyebrow}>
                    {sessionConfig.displayLabel.toUpperCase()}
                  </ThemedText>
                </View>
                <ThemedText weight="bold" style={styles.heroTitle}>
                  What are you taking notes for?
                </ThemedText>
              </Animated.View>

              <View style={styles.typePickerContent}>
                {SESSION_NOTE_TYPES.map((item, index) => {
                  const selected = item.value === sessionNoteType;
                  return (
                    <Animated.View
                      key={item.value}
                      style={
                        !returningToSessionSetup
                          ? {
                              opacity: sessionTypePillAnims[index],
                              transform: [
                                {
                                  translateY: sessionTypePillAnims[
                                    index
                                  ].interpolate({
                                    inputRange: [0, 1],
                                    outputRange: [12, 0],
                                  }),
                                },
                                {
                                  scale: sessionTypePillAnims[
                                    index
                                  ].interpolate({
                                    inputRange: [0, 1],
                                    outputRange: [0.96, 1],
                                  }),
                                },
                              ],
                            }
                          : undefined
                      }>
                      <TouchableOpacity
                        style={[
                          styles.typePill,
                          selected && styles.typePillSelected,
                        ]}
                        onPress={() => {
                          triggerLightHaptic();
                          changeSessionNoteType(item.value);
                        }}
                        activeOpacity={0.75}
                        accessibilityRole="button"
                        disabled={!draftReady}
                        accessibilityState={{selected, disabled: !draftReady}}
                        accessibilityLabel={`${item.label} notes`}>
                        <ThemedText
                          weight="semiBold"
                          style={[
                            styles.typePillText,
                            selected && styles.typePillTextSelected,
                          ]}>
                          {item.label}
                        </ThemedText>
                      </TouchableOpacity>
                    </Animated.View>
                  );
                })}
              </View>

              <Animated.View
                onLayout={e => {
                  const base = e.nativeEvent.layout.y;
                  sessionFormLayout.current = {y: base};
                  (['title', 'speaker'] as const).forEach(key => {
                    const layout = inputLayouts.current[key];
                    if (layout && !layout.absolute) {
                      layout.y += base;
                      layout.absolute = true;
                    }
                  });
                  setInputLayoutVersion(v => v + 1);
                }}
                style={
                  !returningToSessionSetup
                    ? {
                        opacity: sessionFormAnim,
                        transform: [
                          {
                            translateY: sessionFormAnim.interpolate({
                              inputRange: [0, 1],
                              outputRange: [12, 0],
                            }),
                          },
                          {
                            scale: sessionFormAnim.interpolate({
                              inputRange: [0, 1],
                              outputRange: [0.98, 1],
                            }),
                          },
                        ],
                      }
                    : undefined
                }>
                <ThemedText weight="bold" style={styles.formSectionLabel}>
                  {sessionNoteTypeLabel(sessionNoteType).toUpperCase()}
                </ThemedText>

                <ThemedText weight="bold" style={styles.label}>
                  {sessionConfig.titleLabel.toUpperCase()}
                </ThemedText>
                <TextInput
                  ref={titleInputRef}
                  style={styles.input}
                  placeholder={sessionConfig.titlePlaceholder}
                  placeholderTextColor={Colors.placeholderText}
                  value={title}
                  onChangeText={setTitle}
                  returnKeyType="next"
                  blurOnSubmit={false}
                  onSubmitEditing={() => speakerInputRef.current?.focus()}
                  onLayout={e => {
                    const {y, height} = e.nativeEvent.layout;
                    const base = sessionFormLayout.current?.y || 0;
                    inputLayouts.current.title = {
                      y: base + y,
                      height,
                      absolute: base !== 0,
                    };
                  }}
                  onFocus={() => setFocusedInput('title')}
                />

                <ThemedText weight="bold" style={styles.label}>
                  {sessionConfig.personLabel.toUpperCase()}
                </ThemedText>
                <TextInput
                  ref={speakerInputRef}
                  style={styles.input}
                  placeholder={sessionConfig.personPlaceholder}
                  placeholderTextColor={Colors.placeholderText}
                  value={speaker}
                  onChangeText={setSpeaker}
                  returnKeyType={showDetails ? 'next' : 'done'}
                  blurOnSubmit={!showDetails}
                  onSubmitEditing={() => {
                    if (showDetails) {
                      seriesInputRef.current?.focus();
                    } else {
                      Keyboard.dismiss();
                    }
                  }}
                  onLayout={e => {
                    const {y, height} = e.nativeEvent.layout;
                    const base = sessionFormLayout.current?.y || 0;
                    inputLayouts.current.speaker = {
                      y: base + y,
                      height,
                      absolute: base !== 0,
                    };
                  }}
                  onFocus={() => setFocusedInput('speaker')}
                />

                <TouchableOpacity
                  style={styles.toggle}
                  onPress={() => {
                    triggerLightHaptic();
                    pendingSeriesFocusRef.current = !showDetails;
                    setShowDetails(value => !value);
                  }}
                  activeOpacity={0.7}>
                  <View style={styles.toggleIcon}>
                    <Ionicons
                      name={showDetails ? 'remove' : 'add'}
                      size={15}
                      color={Colors.sage}
                    />
                  </View>
                  <ThemedText weight="bold" style={styles.toggleText}>
                    {showDetails ? 'Fewer details' : 'Add more details'}
                  </ThemedText>
                </TouchableOpacity>

                {showDetails && (
                  <View
                    onLayout={e => {
                      const base =
                        (sessionFormLayout.current?.y || 0) +
                        e.nativeEvent.layout.y;
                      detailsLayout.current = {y: base};
                      (['series', 'mainScripture', 'church'] as const).forEach(
                        key => {
                          const layout = inputLayouts.current[key];
                          if (layout && !layout.absolute) {
                            layout.y += base;
                            layout.absolute = true;
                          }
                        },
                      );
                      setInputLayoutVersion(v => v + 1);
                    }}>
                    <ThemedText weight="bold" style={styles.label}>
                      {sessionConfig.details[0].label.toUpperCase()}
                    </ThemedText>
                    <TextInput
                      ref={seriesInputRef}
                      style={styles.input}
                      placeholder={sessionConfig.details[0].placeholder}
                      placeholderTextColor={Colors.placeholderText}
                      value={series}
                      onChangeText={setSeries}
                      returnKeyType="next"
                      blurOnSubmit={false}
                      onSubmitEditing={() => scriptureInputRef.current?.focus()}
                      onLayout={e => {
                        const base = detailsLayout.current?.y || 0;
                        const {y, height} = e.nativeEvent.layout;
                        inputLayouts.current.series = {
                          y: base + y,
                          height,
                          absolute: base !== 0,
                        };
                        if (pendingSeriesFocusRef.current) {
                          pendingSeriesFocusRef.current = false;
                          seriesInputRef.current?.focus();
                        }
                      }}
                      onFocus={() => setFocusedInput('series')}
                    />
                    <ThemedText weight="bold" style={styles.label}>
                      {sessionConfig.details[1].label.toUpperCase()}
                    </ThemedText>
                    {sessionNoteType === 'sermon' ? (
                      <>
                        <View style={styles.scriptureInputRow}>
                          <TextInput
                            ref={scriptureInputRef}
                            style={[styles.input, styles.scriptureInput]}
                            placeholder="Romans 12:1–2..."
                            placeholderTextColor={Colors.placeholderText}
                            value={mainScriptureInput}
                            onChangeText={setMainScriptureInput}
                            blurOnSubmit={false}
                            returnKeyType="next"
                            onSubmitEditing={() => {
                              const trimmed = mainScriptureInput.trim();
                              if (trimmed) {
                                setMainScripture(
                                  prev => (prev ? prev + '; ' : '') + trimmed,
                                );
                                setMainScriptureInput('');
                              }
                              churchInputRef.current?.focus();
                            }}
                            onLayout={e => {
                              const base = detailsLayout.current?.y || 0;
                              const {y, height} = e.nativeEvent.layout;
                              inputLayouts.current.mainScripture = {
                                y: base + y,
                                height,
                                absolute: base !== 0,
                              };
                            }}
                            onFocus={() => setFocusedInput('mainScripture')}
                          />
                          <TouchableOpacity
                            style={styles.addScriptureButton}
                            onPress={() => {
                              triggerLightHaptic();
                              const trimmed = mainScriptureInput.trim();
                              if (!trimmed) {
                                return;
                              }
                              setMainScripture(
                                prev => (prev ? prev + '; ' : '') + trimmed,
                              );
                              setMainScriptureInput('');
                            }}
                            activeOpacity={0.75}
                            accessibilityRole="button"
                            accessibilityLabel="Add main scripture">
                            <Ionicons
                              name="add"
                              size={16}
                              color={Colors.hopeWhite}
                            />
                          </TouchableOpacity>
                        </View>
                        {mainScriptureRefs.length > 0 && (
                          <View style={styles.scriptureChips}>
                            {mainScriptureRefs.map((ref, index) => (
                              <View
                                key={ref + index}
                                style={styles.scriptureChip}>
                                <ThemedText
                                  weight="semiBold"
                                  style={styles.scriptureChipText}
                                  numberOfLines={1}
                                  ellipsizeMode="tail">
                                  {ref}
                                </ThemedText>
                                <TouchableOpacity
                                  onPress={() => {
                                    triggerLightHaptic();
                                    const refs = mainScriptureRefs.filter(
                                      (_, i) => i !== index,
                                    );
                                    setMainScripture(refs.join('; '));
                                  }}
                                  style={styles.scriptureChipRemove}
                                  activeOpacity={0.7}
                                  accessibilityRole="button"
                                  accessibilityLabel="Remove main scripture">
                                  <Ionicons
                                    name="close"
                                    size={14}
                                    color={Colors.sage}
                                  />
                                </TouchableOpacity>
                              </View>
                            ))}
                          </View>
                        )}
                      </>
                    ) : (
                      <TextInput
                        ref={scriptureInputRef}
                        style={styles.input}
                        placeholder={sessionConfig.details[1].placeholder}
                        placeholderTextColor={Colors.placeholderText}
                        value={mainScripture}
                        onChangeText={setMainScripture}
                        returnKeyType="next"
                        blurOnSubmit={false}
                        onSubmitEditing={() => churchInputRef.current?.focus()}
                        onFocus={() => setFocusedInput('mainScripture')}
                      />
                    )}
                    <ThemedText weight="bold" style={styles.label}>
                      {sessionConfig.details[2].label.toUpperCase()}
                    </ThemedText>
                    <TextInput
                      ref={churchInputRef}
                      style={styles.input}
                      placeholder={sessionConfig.details[2].placeholder}
                      placeholderTextColor={Colors.placeholderText}
                      value={church}
                      onChangeText={setChurch}
                      returnKeyType="done"
                      onSubmitEditing={Keyboard.dismiss}
                      onLayout={e => {
                        const base = detailsLayout.current?.y || 0;
                        const {y, height} = e.nativeEvent.layout;
                        inputLayouts.current.church = {
                          y: base + y,
                          height,
                          absolute: base !== 0,
                        };
                      }}
                      onFocus={() => setFocusedInput('church')}
                    />
                  </View>
                )}
              </Animated.View>
            </>
          )}

          {stage === 2 && (
            <>
              {(title.trim() ||
                speaker.trim() ||
                series.trim() ||
                mainScriptureRefs.length > 0 ||
                church.trim()) && (
                <View style={styles.sermonDetails}>
                  <ThemedText weight="bold" style={styles.sermonEyebrow}>
                    {sessionNoteTypeLabel(sessionNoteType).toUpperCase()}
                  </ThemedText>
                  {title.trim() && (
                    <ThemedText weight="bold" style={styles.sermonTitle}>
                      {title}
                    </ThemedText>
                  )}
                  {speaker.trim() && (
                    <ThemedText weight="bold" style={styles.sermonPastor}>
                      {speaker}
                    </ThemedText>
                  )}
                  <ThemedText style={styles.sermonDate}>
                    {sermonDate}
                  </ThemedText>
                  {hasAdditionalDetails && (
                    <>
                      <View style={styles.divider} />
                      <View style={styles.detailGrid}>
                        {series.trim() && (
                          <View style={styles.detailItem}>
                            <ThemedText
                              weight="bold"
                              style={styles.detailLabel}>
                              {sessionConfig.details[0].label.toUpperCase()}
                            </ThemedText>
                            <ThemedText
                              weight="bold"
                              style={styles.detailValue}>
                              {series}
                            </ThemedText>
                          </View>
                        )}
                        {church.trim() && (
                          <View style={styles.detailItem}>
                            <ThemedText
                              weight="bold"
                              style={styles.detailLabel}>
                              {sessionConfig.details[2].label.toUpperCase()}
                            </ThemedText>
                            <ThemedText
                              weight="bold"
                              style={styles.detailValue}>
                              {church}
                            </ThemedText>
                          </View>
                        )}
                        {sessionNoteType !== 'sermon' &&
                          mainScripture.trim() && (
                            <View
                              style={[
                                styles.detailItem,
                                styles.detailItemFull,
                              ]}>
                              <ThemedText
                                weight="bold"
                                style={styles.detailLabel}>
                                {sessionConfig.details[1].label.toUpperCase()}
                              </ThemedText>
                              <ThemedText
                                weight="bold"
                                style={styles.detailValue}>
                                {mainScripture}
                              </ThemedText>
                            </View>
                          )}
                      </View>
                    </>
                  )}
                  {mainScriptureRefs.length > 0 && (
                    <>
                      <ThemedText
                        weight="bold"
                        style={[styles.detailLabel, {marginTop: 18}]}>
                        {mainScriptureRefs.length > 1
                          ? 'MAIN SCRIPTURES'
                          : 'MAIN SCRIPTURE'}
                      </ThemedText>
                      {mainScriptureRefs.map((ref, index) => (
                        <View key={ref + index}>
                          {index > 0 && <View style={styles.divider} />}
                          <TouchableOpacity
                            style={styles.sermonQuote}
                            activeOpacity={0.9}
                            onPress={() => {
                              triggerLightHaptic();
                              setScriptureReaderIndex(index);
                              setScriptureReaderOpen(true);
                            }}
                            accessibilityRole="button"
                            accessibilityLabel="Open scripture in reader">
                            <View style={styles.sermonQuoteLine} />
                            <View style={styles.sermonQuoteContent}>
                              {scriptureLoading ? (
                                <ScriptureLoadingSkeleton
                                  variant="inline"
                                  lines={3}
                                />
                              ) : (
                                <Text
                                  style={styles.sermonQuoteText}
                                  numberOfLines={4}
                                  ellipsizeMode="tail"
                                  textBreakStrategy="simple"
                                  allowFontScaling
                                  maxFontSizeMultiplier={1.2}>
                                  {mainScriptureTexts[index] || ref}
                                </Text>
                              )}
                              {mainScriptureTexts[index] && (
                                <View style={styles.sermonQuoteReferenceRow}>
                                  <ThemedText
                                    weight="semiBold"
                                    style={styles.sermonQuoteReference}
                                    maxFontSizeMultiplier={1.1}>
                                    {ref.toUpperCase()} {bibleVersion}
                                  </ThemedText>
                                  <TouchableOpacity
                                    style={[
                                      styles.scriptureAction,
                                      {marginLeft: 4},
                                    ]}
                                    onPress={() => handleShareScripture(index)}
                                    activeOpacity={0.7}
                                    accessibilityRole="button"
                                    accessibilityLabel="Share scripture">
                                    <Ionicons
                                      name="paper-plane-outline"
                                      size={16}
                                      color={Colors.sage}
                                    />
                                  </TouchableOpacity>
                                  <TouchableOpacity
                                    style={[
                                      styles.scriptureAction,
                                      {marginLeft: 4},
                                    ]}
                                    onPress={() => {
                                      triggerLightHaptic();
                                      setBibleCopyrightOpen(true);
                                    }}
                                    activeOpacity={0.7}
                                    accessibilityRole="button"
                                    accessibilityLabel="Bible translation information">
                                    <Ionicons
                                      name="information-circle-outline"
                                      size={16}
                                      color={Colors.sage}
                                    />
                                  </TouchableOpacity>
                                </View>
                              )}
                            </View>
                          </TouchableOpacity>
                        </View>
                      ))}
                    </>
                  )}
                  <View style={styles.divider} />
                </View>
              )}
              <View
                style={styles.editor}
                onLayout={e => {
                  editorLayout.current = {y: e.nativeEvent.layout.y};
                }}>
                {blocks.length === 0 && (
                  <View style={styles.notesEmptyState}>
                    <ThemedText
                      weight="semiBold"
                      style={styles.notesEmptyTitle}>
                      Tap Write to begin.
                    </ThemedText>
                    <ThemedText style={styles.notesEmptyText}>
                      Or tap + to add a note block, then choose Browse to see
                      all block types.
                    </ThemedText>
                  </View>
                )}
                {blocks
                  .filter(block => !block.parentColumnId)
                  .map(block => {
                    const index = blocks.findIndex(
                      item => item.id === block.id,
                    );
                    return (
                      <DraggableJournalBlock
                        key={block.id}
                        blockId={block.id}
                        selected={focusedInput === block.id}
                        shiftY={(() => {
                          if (
                            !dragPreview ||
                            dragPreview.blockId === block.id
                          ) {
                            return 0;
                          }
                          if (
                            dragPreview.targetIndex > dragPreview.fromIndex &&
                            index > dragPreview.fromIndex &&
                            index <= dragPreview.targetIndex
                          ) {
                            return -dragPreview.blockHeight;
                          }
                          if (
                            dragPreview.targetIndex < dragPreview.fromIndex &&
                            index >= dragPreview.targetIndex &&
                            index < dragPreview.fromIndex
                          ) {
                            return dragPreview.blockHeight;
                          }
                          return 0;
                        })()}
                        onSelect={() => {
                          setFocusedInput(block.id);
                          setColumnTarget(null);
                        }}
                        onLayout={layout =>
                          blockLayoutsRef.current.set(block.id, layout)
                        }
                        onDragStart={handleDragBlockStart}
                        onDragMove={handleDragBlockMove}
                        onDragEnd={handleDragBlock}>
                        {renderBlock(block, index)}
                      </DraggableJournalBlock>
                    );
                  })}
              </View>
            </>
          )}

          {stage === 3 && (
            <>
              <View style={styles.coverIntro}>
                <View style={styles.coverSavedIcon}>
                  <Ionicons
                    name="reader-outline"
                    size={23}
                    color={Colors.hopeWhite}
                  />
                </View>
                <ThemedText weight="bold" style={styles.coverSavedLabel}>
                  {sessionConfig.displayLabel.toUpperCase()} SAVED
                </ThemedText>
                <ThemedText weight="bold" style={styles.coverWhatTitle}>
                  What you captured
                </ThemedText>
                <ThemedText style={styles.coverSubtitle}>
                  {sessionConfig.savedCopy}
                </ThemedText>
              </View>

              <View style={styles.coverCard}>
                <View style={styles.coverCardHeader}>
                  <View style={styles.coverCardIcon}>
                    <Ionicons
                      name="reader-outline"
                      size={16}
                      color={Colors.sage}
                    />
                  </View>
                  <View style={styles.coverCardHeaderCopy}>
                    <ThemedText weight="bold" style={styles.eyebrow}>
                      {sessionConfig.rememberedCopy}
                    </ThemedText>
                    <ThemedText style={styles.coverDate}>
                      {coverDate}
                    </ThemedText>
                  </View>
                </View>
                <ThemedText weight="bold" style={styles.coverSermonTitle}>
                  {title.trim() ||
                    `This ${sessionConfig.shortLabel.toLowerCase()}`}
                </ThemedText>
                {series.trim() ? (
                  <ThemedText style={styles.coverDetail}>{series}</ThemedText>
                ) : null}
                {speaker.trim() || mainScriptureRefs[0] ? (
                  <ThemedText style={styles.coverDetail}>
                    {speaker.trim() || sessionConfig.shortLabel}
                    {mainScriptureRefs[0] ? ` · ${mainScriptureRefs[0]}` : ''}
                  </ThemedText>
                ) : null}

                {(() => {
                  const preferredKinds: BlockKind[] = [
                    'scripture',
                    'key',
                    'quote',
                    'prayer',
                  ];
                  const orderedStats = [...summary].sort((left, right) => {
                    const leftPriority = preferredKinds.indexOf(
                      left.kind as BlockKind,
                    );
                    const rightPriority = preferredKinds.indexOf(
                      right.kind as BlockKind,
                    );
                    return (
                      right.count - left.count ||
                      (leftPriority < 0
                        ? preferredKinds.length
                        : leftPriority) -
                        (rightPriority < 0
                          ? preferredKinds.length
                          : rightPriority)
                    );
                  });
                  if (!orderedStats.length) {
                    return null;
                  }
                  const visibleStats = showAllStats
                    ? orderedStats
                    : orderedStats.slice(0, 4);
                  const hiddenCount = orderedStats.length - 4;
                  return (
                    <>
                      <View style={styles.coverStats}>
                        {visibleStats.map(item => (
                          <View key={item.kind} style={styles.coverStatItem}>
                            <View style={styles.coverStatIcon}>
                              {item.kind === 'text' ? (
                                <Ionicons
                                  name="document-text-outline"
                                  size={16}
                                  color={Colors.sage}
                                />
                              ) : (
                                <BlockIcon
                                  config={BLOCKS[item.kind as BlockKind]}
                                  size={16}
                                  color={Colors.sage}
                                />
                              )}
                            </View>
                            <View style={styles.coverStatCopy}>
                              <ThemedText
                                weight="bold"
                                style={styles.coverStatNumber}>
                                {item.count}
                              </ThemedText>
                              <ThemedText style={styles.coverStatLabel}>
                                {item.label}
                              </ThemedText>
                            </View>
                          </View>
                        ))}
                      </View>
                      {hiddenCount > 0 ? (
                        <TouchableOpacity
                          style={styles.coverShowMore}
                          onPress={() => setShowAllStats(value => !value)}>
                          <ThemedText
                            weight="semiBold"
                            style={styles.coverShowMoreText}>
                            {showAllStats
                              ? 'Show less'
                              : `+ ${hiddenCount} more`}
                          </ThemedText>
                        </TouchableOpacity>
                      ) : null}
                    </>
                  );
                })()}
              </View>

              {coverFirstQuote ? (
                <View style={styles.coverQuoteCard}>
                  <View style={styles.coverQuoteIcon}>
                    <Ionicons
                      name="chatbox-ellipses-outline"
                      size={16}
                      color={Colors.sage}
                    />
                  </View>
                  <View style={styles.coverQuoteCopy}>
                    <ThemedText weight="bold" style={styles.eyebrow}>
                      A LINE YOU CAPTURED
                    </ThemedText>
                    <ThemedText weight="bold" style={styles.lineCaptured}>
                      “{coverFirstQuote}”
                    </ThemedText>
                  </View>
                </View>
              ) : null}

              <View style={styles.coverActions}>
                <TouchableOpacity
                  style={styles.startReflectingButton}
                  onPress={() => {
                    triggerLightHaptic();
                    goTo(4);
                  }}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel="Start reflecting on these notes">
                  <ThemedText weight="bold" style={styles.startButtonText}>
                    Start reflecting
                  </ThemedText>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.coverBackButton}
                  onPress={() => {
                    triggerLightHaptic();
                    goTo(2);
                  }}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel="Return to notes">
                  <Ionicons name="chevron-back" size={16} color={Colors.sage} />
                  <ThemedText weight="semiBold" style={styles.coverBackText}>
                    Return to notes
                  </ThemedText>
                </TouchableOpacity>
              </View>
            </>
          )}

          {stage === 4 &&
            (() => {
              const copy = getSessionNoteReflectionCopy(
                sessionNoteType,
                mainScriptureRefs[0],
              );
              const bindings = [
                {value: notice, onChange: setNotice},
                {value: carry, onChange: setCarry},
                {value: prayer, onChange: setPrayer},
                {value: prayerAnswer, onChange: setPrayerAnswer},
              ];
              const step = {
                ...copy[reflectionStep],
                ...bindings[reflectionStep],
              };
              const isLastStep = reflectionStep === 3;

              return (
                <>
                  <ThemedText style={styles.reflectionCounter}>
                    {reflectionStep + 1} of 4
                  </ThemedText>

                  <View style={styles.reflectionProgress}>
                    <View
                      style={[
                        styles.reflectionProgressFill,
                        {
                          width: `${((reflectionStep + 1) / 4) * 100}%`,
                        },
                      ]}
                    />
                  </View>

                  <View style={styles.reflectionLabelRow}>
                    {isLastStep ? (
                      <Ionicons
                        name="leaf-outline"
                        size={16}
                        color={Colors.sage}
                      />
                    ) : (
                      <Sparkles size={16} color={Colors.sage} />
                    )}
                    <ThemedText
                      weight="semiBold"
                      style={styles.reflectionLabel}>
                      {isLastStep ? 'Prayer' : 'Reflection'}
                    </ThemedText>
                  </View>

                  <ThemedText weight="bold" style={styles.reflectionQuestion}>
                    {step.title}
                  </ThemedText>

                  <ThemedText style={styles.reflectionPrompt}>
                    {step.subtitle}
                  </ThemedText>

                  <TextInput
                    style={styles.reflectionInput}
                    multiline
                    autoFocus={stage === 4}
                    placeholder="Start writing..."
                    placeholderTextColor={Colors.textGray}
                    value={step.value}
                    onChangeText={step.onChange}
                    textAlignVertical="top"
                  />

                  <View style={{height: 120}} />
                </>
              );
            })()}
        </ScrollView>
      </Animated.View>
      {stage === 1 && title.trim().length > 0 && (
        <AnimatedTouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Start taking notes"
          activeOpacity={0.7}
          style={[
            styles.startButton,
            styles.floatingStartButton,
            {bottom: composerBottom},
          ]}
          onPress={() => {
            const trimmed = mainScriptureInput.trim();
            if (trimmed) {
              setMainScripture(prev => (prev ? prev + '; ' : '') + trimmed);
              setMainScriptureInput('');
            }
            goTo(2);
          }}>
          <ThemedText weight="bold" style={styles.startButtonText}>
            Start taking notes
          </ThemedText>
        </AnimatedTouchableOpacity>
      )}
      {stage === 4 && (
        <AnimatedTouchableOpacity
          style={[styles.reflectionFab, {bottom: startButtonBottom}]}
          activeOpacity={0.7}
          onPress={() => {
            triggerLightHaptic();
            if (reflectionStep === 3) {
              Keyboard.dismiss();
              saveSermon(true).then(didSave => {
                if (didSave) {
                  goTo(5);
                }
              });
            } else {
              pageTransitionAnim.stopAnimation();
              pageTransitionAnim.setValue(0);
              setReflectionStep(reflectionStep + 1);
              scrollRef.current?.scrollTo({y: 0, animated: false});
            }
          }}>
          <Ionicons
            name={reflectionStep === 3 ? 'checkmark' : 'chevron-forward'}
            size={24}
            color={Colors.hopeWhite}
          />
        </AnimatedTouchableOpacity>
      )}

      {stage === 5 && (
        <Animated.View
          style={[
            styles.savedStage,
            {minHeight: screenHeight - insets.top - insets.bottom},
            {
              opacity: savedStageAnim,
              transform: [
                {
                  translateY: savedStageAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [30, 0],
                  }),
                },
              ],
            },
          ]}>
          <Animated.View
            style={[
              styles.savedCheckCircle,
              {
                opacity: savedCheckCircleAnim,
                transform: [
                  {
                    scale: savedCheckCircleAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.4, 1],
                    }),
                  },
                ],
              },
            ]}>
            <Ionicons name="checkmark" size={34} color={Colors.sage} />
          </Animated.View>

          <ThemedText weight="semiBold" style={styles.savedEyebrow}>
            REFLECTION SAVED
          </ThemedText>

          <ThemedText weight="bold" style={styles.savedTitle}>
            {sessionConfig.reflectedCopy}
          </ThemedText>

          <ThemedText style={styles.savedSubtitle}>
            Your notes, reflection, and prayer are saved together so you can
            return to what you captured and how you responded.
          </ThemedText>

          <View style={styles.savedCard}>
            <ThemedText weight="semiBold" style={styles.savedCardEyebrow}>
              {sessionConfig.includesCopy}
            </ThemedText>
            <ThemedText weight="bold" style={styles.savedCardTitle}>
              {title.trim() || `This ${sessionConfig.shortLabel.toLowerCase()}`}
            </ThemedText>

            <View style={styles.savedIncludes}>
              {(() => {
                const noteCount = blocks.filter(hasBlockContent).length;
                const reflectionCount = [notice, carry].filter(s =>
                  s.trim(),
                ).length;
                const prayerCount = [prayer, prayerAnswer].filter(s =>
                  s.trim(),
                ).length;
                return (
                  <>
                    <View style={styles.savedIncludeItem}>
                      <ThemedText
                        weight="bold"
                        style={styles.savedIncludeCount}>
                        {noteCount}
                      </ThemedText>
                      <ThemedText style={styles.savedIncludeLabel}>
                        {noteCount === 1 ? 'Note' : 'Notes'}
                      </ThemedText>
                    </View>

                    <View style={styles.savedIncludeDivider} />

                    <View style={styles.savedIncludeItem}>
                      <ThemedText
                        weight="bold"
                        style={styles.savedIncludeCount}>
                        {reflectionCount}
                      </ThemedText>
                      <ThemedText style={styles.savedIncludeLabel}>
                        {reflectionCount === 1 ? 'Reflection' : 'Reflections'}
                      </ThemedText>
                    </View>

                    <View style={styles.savedIncludeDivider} />

                    <View style={styles.savedIncludeItem}>
                      <ThemedText
                        weight="bold"
                        style={styles.savedIncludeCount}>
                        {prayerCount}
                      </ThemedText>
                      <ThemedText style={styles.savedIncludeLabel}>
                        {prayerCount === 1 ? 'Prayer' : 'Prayers'}
                      </ThemedText>
                    </View>
                  </>
                );
              })()}
            </View>
          </View>

          <TouchableOpacity
            style={styles.savedPrimaryButton}
            activeOpacity={0.7}
            onPress={() => {
              triggerLightHaptic();
              closeSessionNotes();
            }}>
            <ThemedText weight="bold" style={styles.savedPrimaryButtonText}>
              {sessionConfig.viewCopy}
            </ThemedText>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.savedSecondaryButton}
            activeOpacity={0.7}
            onPress={closeSessionNotes}>
            <ThemedText
              weight="semiBold"
              style={styles.savedSecondaryButtonText}>
              Done
            </ThemedText>
          </TouchableOpacity>
        </Animated.View>
      )}

      {stage === 2 && (
        <Animated.View
          pointerEvents="box-none"
          style={[styles.floatingComposer, {bottom: composerBottom}]}>
          {showMore && (
            <JournalBlockPickerMenu
              kinds={CAPTURE_KINDS.filter(
                kind =>
                  !columnTarget || NOTE_BLOCK_REGISTRY[kind].allowInColumn,
              )}
              animations={pillAnimations}
              onSelectStart={() => triggerMediumHaptic()}
              onSelect={selectCaptureKind}
            />
          )}
          <Animated.View
            style={[
              {width: '100%'},
              {
                opacity: actionBarAnim,
                transform: [
                  {
                    translateX: actionBarAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [20, 0],
                    }),
                  },
                ],
              },
            ]}>
            <JournalComposerBar
              onBack={() => runAfterClosingPicker(() => goTo(1, false))}
              onWrite={() => runAfterClosingPicker(() => addBlock('text'))}
              onAdd={() => {
                triggerLightHaptic();
                if (showMore) closeCapturePicker();
                else openCapturePicker();
              }}
              onNext={() =>
                runAfterClosingPicker(async () => {
                  if (await saveSermon(false)) goTo(3);
                })
              }
              addOpen={showMore}
              plusRotation={plusRotation}
              pickerColorAnim={pickerColorAnim}
              actionAnimations={actionButtonAnims}
              backLabel={`Edit ${sessionConfig.shortLabel.toLowerCase()} details`}
              nextLabel="Finished taking notes"
              nextDisabled={isSaving}
            />
          </Animated.View>
        </Animated.View>
      )}

      <JournalPhotoSourcePicker
        visible={photoSourceOpen}
        onClose={() => setPhotoSourceOpen(false)}
        onImageSelected={photo => addBlock('photo', {uri: photo.uri})}
      />

      <ScriptureReaderModal
        visible={scriptureReaderOpen}
        passages={mainScriptureRefs.map(r => ({reference: r}))}
        initialIndex={scriptureReaderIndex}
        version={bibleVersion}
        onClose={() => setScriptureReaderOpen(false)}
      />

      <ShareDropdownModal
        visible={shareDropdownOpen}
        onClose={() => setShareDropdownOpen(false)}
        onExportPDF={handleExportPDF}
        shareText={`I’m using Journal by siFia to capture ${sessionConfig.displayLabel.toLowerCase()}, reflections, and prayer.`}
        shareTitle="Share Journal by siFia with friends"
        exportSubject={sessionConfig.displayLabel.toLowerCase()}
      />

      <ShareComposer
        visible={shareComposerOpen}
        text={shareComposerText}
        onClose={() => setShareComposerOpen(false)}
      />

      <BibleCopyrightModal
        visible={bibleCopyrightOpen}
        onClose={() => setBibleCopyrightOpen(false)}
        bibleVersion={bibleVersion}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: {flex: 1, backgroundColor: Colors.lightBackground},
  closeButton: {
    position: 'absolute',
    right: 18,
    zIndex: 21,
    width: 42,
    height: 42,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.cardBackground,
    borderRadius: 999,
  },
  deleteButton: {
    position: 'absolute',
    right: 70,
    zIndex: 21,
    width: 42,
    height: 42,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'transparent',
  },
  shareButton: {
    position: 'absolute',
    right: 18,
    zIndex: 21,
    width: 42,
    height: 42,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.cardBackground,
    borderRadius: 999,
  },
  editButton: {
    position: 'absolute',
    right: 70,
    zIndex: 21,
    width: 42,
    height: 42,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.cardBackground,
    borderRadius: 999,
  },
  shareButtonPressable: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  content: {paddingHorizontal: 22, paddingBottom: 0, flexGrow: 1},
  eyebrow: {fontSize: 10, letterSpacing: 1.5, color: Colors.sage},
  title: {
    fontFamily: Fonts.lora.bold,
    fontSize: 28,
    lineHeight: 34,
    color: Colors.text,
    marginTop: 7,
  },
  lead: {
    fontSize: 13,
    lineHeight: 20,
    color: Colors.textGray,
    marginTop: 6,
    marginBottom: 20,
  },
  label: {
    fontSize: 10,
    letterSpacing: 1.6,
    color: Colors.sage,
    marginTop: 20,
    marginBottom: 8,
  },
  optional: {fontSize: 13, color: Colors.textGray},
  input: {
    minHeight: 42,
    paddingHorizontal: 0,
    paddingTop: 2,
    paddingBottom: 8,
    borderWidth: 0,
    fontFamily: Fonts.regular,
    fontSize: 16,
    color: Colors.text,
    backgroundColor: 'transparent',
  },
  scriptureInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  scriptureInput: {
    flex: 1,
    marginRight: 12,
  },
  addScriptureButton: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: Colors.sage,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scriptureChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 12,
    marginBottom: 4,
  },
  scriptureChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.anchorBlueLight,
    borderRadius: 16,
    paddingVertical: 6,
    paddingHorizontal: 12,
    marginRight: 8,
    marginBottom: 8,
    maxWidth: '100%',
  },
  scriptureChipText: {
    fontSize: 13,
    color: Colors.text,
    maxWidth: 160,
  },
  scriptureChipRemove: {
    marginLeft: 6,
    padding: 2,
  },
  heroHeader: {
    marginTop: 4,
    marginBottom: 24,
    alignItems: 'center',
  },
  heroEyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 24,
  },
  heroEyebrow: {
    fontSize: 11,
    letterSpacing: 2.4,
    color: Colors.sage,
    textAlign: 'center',
  },
  heroTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 29,
    lineHeight: 36,
    color: Colors.text,
    maxWidth: 320,
    textAlign: 'center',
  },
  typePickerContent: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
    marginTop: 18,
    marginBottom: 36,
  },
  typePill: {
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: 28,
    borderWidth: 0.5,
    borderColor: 'rgba(82, 106, 91, 0.2)',
    backgroundColor: 'rgba(82, 106, 91, 0.08)',
  },
  typePillSelected: {
    borderColor: Colors.sage,
    backgroundColor: Colors.sageMuted,
  },
  typePillText: {fontSize: 15, color: Colors.text},
  typePillTextSelected: {color: Colors.hopeWhite},
  formSectionLabel: {
    fontSize: 10,
    letterSpacing: 1.8,
    color: Colors.textGray,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: Colors.cardBorder,
    marginBottom: 2,
  },
  textarea: {minHeight: 90, textAlignVertical: 'top'},
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 20,
    alignSelf: 'flex-start',
  },
  toggleIcon: {
    width: 25,
    height: 25,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.anchorBlueLight,
  },
  toggleText: {fontSize: 11, letterSpacing: 0.6, color: Colors.sage},
  grid: {flexDirection: 'row', gap: 10},
  flex: {flex: 1},
  primary: {
    minHeight: 48,
    borderRadius: 14,
    backgroundColor: Colors.sage,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    marginTop: 18,
  },
  primaryText: {fontSize: 13, color: Colors.hopeWhite},
  startButton: {
    minHeight: 54,
    borderRadius: 27,
    backgroundColor: Colors.sage,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    shadowColor: Colors.text,
    shadowOpacity: 0.16,
    shadowRadius: 9,
    shadowOffset: {width: 0, height: 4},
    elevation: 6,
  },
  startButtonText: {fontSize: 15, color: Colors.hopeWhite},
  floatingStartButton: {
    position: 'absolute',
    left: 18,
    right: 18,
    zIndex: 20,
  },
  quiet: {padding: 15, alignItems: 'center'},
  quietText: {fontSize: 12, color: Colors.textGray},
  toolbar: {flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginBottom: 10},
  tool: {
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    backgroundColor: Colors.cardBackground,
    borderRadius: 20,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  toolText: {fontSize: 11, color: Colors.sage},
  floatingComposer: {
    position: 'absolute',
    left: 18,
    right: 18,
    zIndex: 30,
    alignItems: 'flex-end',
  },
  floatingTools: {
    width: '100%',
    marginBottom: 9,
  },
  floatingToolsContent: {
    alignItems: 'flex-end',
    gap: 7,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  floatingTool: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 34,
    paddingLeft: 5,
    paddingRight: 12,
    borderWidth: 1,
    borderColor: Colors.sage,
    borderRadius: 17,
    backgroundColor: Colors.cardBackground,
    shadowColor: Colors.text,
    shadowOpacity: 0.1,
    shadowRadius: 5,
    shadowOffset: {width: 0, height: 2},
    elevation: 3,
  },
  floatingToolLast: {},
  floatingToolIcon: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: Colors.anchorBlueLight,
  },
  floatingToolText: {
    fontSize: 10,
    letterSpacing: 0.7,
    color: Colors.text,
  },
  floatingActions: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  floatingCircleAnimationWrapper: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatingWriteAnimationWrapper: {flex: 1, height: 48},
  floatingBackButton: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    backgroundColor: Colors.cardBackground,
  },
  journalButton: {
    width: '100%',
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: 24,
    backgroundColor: Colors.sage,
    shadowColor: Colors.text,
    shadowOpacity: 0.16,
    shadowRadius: 9,
    shadowOffset: {width: 0, height: 4},
    elevation: 6,
  },
  journalButtonText: {fontSize: 13, color: Colors.hopeWhite},
  capturePickerButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    backgroundColor: Colors.sage,
    shadowColor: Colors.text,
    shadowOpacity: 0.16,
    shadowRadius: 9,
    shadowOffset: {width: 0, height: 4},
    elevation: 6,
  },
  capturePickerButtonOpen: {backgroundColor: Colors.text},
  finishNotesButton: {
    width: 48,
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    backgroundColor: Colors.sage,
    shadowColor: Colors.text,
    shadowOpacity: 0.16,
    shadowRadius: 9,
    shadowOffset: {width: 0, height: 4},
    elevation: 6,
  },
  keyboardHint: {
    marginTop: 5,
    marginRight: 4,
    fontSize: 9,
    color: Colors.textGray,
  },
  sermonDetails: {
    marginTop: 0,
    marginBottom: 8,
    paddingTop: 8,
    paddingBottom: 0,
  },
  sermonDate: {
    fontSize: 11,
    letterSpacing: 1.5,
    color: Colors.textGray,
    textTransform: 'uppercase',
    textAlign: 'left',
    marginBottom: 0,
  },
  sermonEyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    color: Colors.sage,
    textTransform: 'uppercase',
    marginBottom: 6,
  },
  sermonTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 32,
    lineHeight: 38,
    color: Colors.text,
    marginBottom: 6,
  },
  sermonPastor: {
    fontFamily: Fonts.lora.bold,
    fontSize: 16,
    color: Colors.sage,
    marginBottom: 8,
  },
  divider: {
    height: 1,
    backgroundColor: Colors.cardBorder,
    marginVertical: 14,
  },
  detailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 16,
  },
  detailItem: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '46%',
    minWidth: 0,
  },
  detailLabel: {
    fontSize: 10,
    letterSpacing: 1.2,
    color: Colors.textGray,
    textTransform: 'uppercase',
    marginBottom: 5,
  },
  detailValue: {
    fontSize: 15,
    color: Colors.text,
    flex: 1,
  },
  detailValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  scriptureAction: {
    padding: 2,
    marginLeft: 0,
  },
  detailItemFull: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: '100%',
    width: '100%',
    paddingBottom: 4,
  },
  detailScripturesList: {
    width: '100%',
  },
  detailScriptureReference: {
    fontSize: 15,
    color: Colors.text,
    textAlign: 'left',
    marginRight: 8,
    maxWidth: '82%',
  },
  sermonQuote: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'stretch',
    marginTop: 12,
  },
  sermonQuoteLine: {
    width: 4,
    borderRadius: 2,
    backgroundColor: Colors.anchorBlueLight,
  },
  sermonQuoteContent: {
    flex: 1,
    paddingLeft: 14,
  },
  sermonQuoteText: {
    fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
    fontStyle: 'italic',
    fontSize: 15,
    color: Colors.textGray,
    lineHeight: 22,
    textAlign: 'left',
  },
  sermonQuoteReference: {
    fontSize: 9,
    lineHeight: 13,
    letterSpacing: 1.2,
    color: Colors.sageMuted,
    textAlign: 'left',
    marginRight: 4,
  },
  sermonQuoteReferenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    marginTop: 8,
  },
  editor: {
    borderWidth: 0,
    backgroundColor: 'transparent',
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 12,
    minHeight: 330,
  },
  notesEmptyState: {
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingVertical: 48,
  },
  notesEmptyTitle: {
    fontSize: 15,
    color: Colors.text,
    textAlign: 'center',
  },
  notesEmptyText: {
    maxWidth: 280,
    marginTop: 8,
    fontSize: 13,
    lineHeight: 20,
    color: Colors.textGray,
    textAlign: 'center',
  },
  freeText: {
    minHeight: 70,
    padding: 8,
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 23,
    color: Colors.text,
    textAlignVertical: 'top',
    marginBottom: JOURNAL_BLOCK_GAP,
  },
  capture: {
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 14,
    padding: 12,
    marginBottom: JOURNAL_BLOCK_GAP,
  },
  keyCapture: {
    backgroundColor: '#EDF1EC',
    borderColor: '#D7DED7',
    borderLeftWidth: 3,
    borderLeftColor: Colors.sage,
  },
  quoteCapture: {backgroundColor: '#F4F3ED', borderColor: Colors.cardBorder},
  songCapture: {backgroundColor: '#F1F2ED', borderColor: '#DCE1DA'},
  bookCapture: {backgroundColor: '#F0F2ED', borderColor: '#D9E0D9'},
  outlineCapture: {backgroundColor: Colors.cardBackground},
  characterCapture: {backgroundColor: '#F2F1EB', borderColor: '#DEE1D9'},
  languageCapture: {backgroundColor: '#EAEFEA', borderColor: '#D5DED6'},
  linkCapture: {backgroundColor: Colors.cardBackground},
  tableCapture: {backgroundColor: Colors.cardBackground},
  historyCapture: {backgroundColor: '#EEF1EC', borderColor: '#DAE0D8'},
  rememberCapture: {
    backgroundColor: '#F1F2ED',
    borderColor: '#DCE1DA',
  },
  scriptureCapture: {
    backgroundColor: Colors.anchorBlueLight,
    borderColor: '#D4DDD4',
  },
  responseCapture: {backgroundColor: '#EDF1EC', borderColor: '#D7DED7'},
  questionCapture: {backgroundColor: Colors.cardBackground},
  reflection_questionCapture: {
    backgroundColor: '#E9F0EA',
    borderColor: '#D3DED4',
  },
  revisitCapture: {backgroundColor: '#F4F3ED', borderColor: Colors.cardBorder},
  prayerCapture: {
    backgroundColor: '#E9EEE9',
    borderColor: '#D4DDD5',
  },
  textCapture: {},
  captureHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  captureLabelRow: {flexDirection: 'row', alignItems: 'center', gap: 6},
  captureLabel: {fontSize: 10, letterSpacing: 1.2, color: Colors.sage},
  captureInput: {
    minHeight: 54,
    paddingTop: 9,
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 21,
    color: Colors.text,
    textAlignVertical: 'top',
  },
  scriptureLookupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  scriptureLookupInput: {flex: 1, marginTop: 0, paddingHorizontal: 0},
  scripturePreview: {
    marginTop: 8,
    padding: 11,
    borderRadius: 12,
    backgroundColor: Colors.anchorBlueLight,
  },
  scripturePreviewText: {
    fontFamily: Fonts.lora.regular,
    fontSize: 14,
    lineHeight: 21,
    color: Colors.text,
  },
  scripturePreviewReferenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 7,
  },
  scripturePreviewReference: {
    fontSize: 10,
    color: Colors.sage,
  },
  openLink: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 18,
    backgroundColor: Colors.anchorBlueLight,
  },
  openLinkText: {fontSize: 11, color: Colors.sage},
  // Also used by the read-only Session Notes detail screen.
  savedTableHorizontalScroll: {marginBottom: JOURNAL_BLOCK_GAP},
  savedTableGrid: {
    flexGrow: 1,
    paddingTop: 9,
    paddingBottom: 3,
  },
  savedTableRow: {flexDirection: 'row'},
  savedTableCell: {
    width: 126,
    minHeight: 34,
    paddingHorizontal: 5,
    paddingVertical: 5,
    borderWidth: 0.5,
    borderColor: Colors.cardBorder,
    fontSize: 12,
    lineHeight: 17,
    color: Colors.text,
  },
  savedTableHeaderCell: {backgroundColor: Colors.anchorBlueLight},
  languageKindChoices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  languageKindChoice: {
    flexGrow: 1,
    flexBasis: '47%',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 16,
    backgroundColor: Colors.cardBackground,
  },
  languageKindChoiceActive: {
    backgroundColor: Colors.sage,
    borderColor: Colors.sage,
  },
  languageKindText: {fontSize: 10, color: Colors.textGray},
  languageKindTextActive: {color: Colors.hopeWhite},
  historyChoices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  historyChoice: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 16,
    backgroundColor: Colors.cardBackground,
  },
  historyChoiceActive: {backgroundColor: Colors.sage, borderColor: Colors.sage},
  historyChoiceText: {fontSize: 10, color: Colors.textGray},
  historyChoiceTextActive: {color: Colors.hopeWhite},
  historyDetailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 9,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 12,
    backgroundColor: Colors.cardBackground,
  },
  historyDetailInput: {flex: 1, minHeight: 42, paddingTop: 0},
  eraChoice: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: Colors.anchorBlueLight,
  },
  eraChoiceActive: {backgroundColor: Colors.sage},
  eraChoiceText: {fontSize: 9, color: Colors.sage},
  eraChoiceTextActive: {color: Colors.hopeWhite},
  characterName: {
    minHeight: 38,
    paddingTop: 7,
    fontSize: 16,
    lineHeight: 21,
  },
  characterReflection: {
    minHeight: 46,
    marginTop: 2,
    paddingTop: 5,
    fontSize: 13,
    lineHeight: 19,
  },
  characterScripture: {
    minHeight: 34,
    paddingTop: 4,
    paddingBottom: 2,
  },
  characterNote: {marginTop: 8},
  serifInput: {fontFamily: Fonts.lora.regular, fontSize: 16, lineHeight: 24},
  secondaryInput: {
    paddingTop: 7,
    fontFamily: Fonts.regular,
    fontSize: 12,
    color: Colors.textGray,
  },
  writeButtonIcon: {marginRight: 1},
  saveStatus: {
    fontSize: 11,
    color: Colors.textGray,
    textAlign: 'center',
    marginTop: 9,
  },
  summary: {
    backgroundColor: Colors.anchorBlueLight,
    borderRadius: 18,
    padding: 16,
    marginBottom: 20,
  },
  summaryTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 20,
    color: Colors.text,
    marginTop: 6,
  },
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 11},
  chip: {
    backgroundColor: Colors.cardBackground,
    borderRadius: 18,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  chipText: {fontSize: 10, color: Colors.sage},
  review: {fontSize: 11, color: Colors.sage, marginTop: 15},
  expandableReflection: {
    marginBottom: 10,
    paddingHorizontal: 15,
    paddingVertical: 14,
    borderWidth: 0,
    borderRadius: 16,
    backgroundColor: Colors.anchorBlueLight,
  },
  expandableReflectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  expandableReflectionInput: {
    minHeight: 88,
    marginTop: 10,
    paddingHorizontal: 0,
    paddingVertical: 4,
    borderWidth: 0,
    backgroundColor: 'transparent',
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 22,
    color: Colors.text,
    textAlignVertical: 'top',
  },
  reflectionStep: {
    flexDirection: 'row',
    gap: 12,
    borderTopWidth: 1,
    borderTopColor: Colors.cardBorder,
    paddingVertical: 20,
  },
  number: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: Colors.anchorBlueLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  numberText: {fontSize: 11, color: Colors.sage},
  stepTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 20,
    lineHeight: 26,
    color: Colors.text,
    marginTop: 5,
  },
  stepDetail: {
    fontSize: 12,
    lineHeight: 18,
    color: Colors.textGray,
    marginTop: 4,
    marginBottom: 11,
  },
  choices: {flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginBottom: 10},
  choice: {
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    backgroundColor: Colors.cardBackground,
    borderRadius: 18,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  choiceActive: {backgroundColor: Colors.sage, borderColor: Colors.sage},
  choiceText: {fontSize: 11, color: Colors.textGray},
  choiceTextActive: {color: Colors.hopeWhite},
  finished: {
    backgroundColor: Colors.anchorBlueLight,
    borderRadius: 18,
    padding: 18,
    marginTop: 18,
  },
  finishedTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 22,
    color: Colors.text,
    marginTop: 6,
  },
  sectionDivider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 15,
  },
  sectionLine: {
    width: 32,
    height: 2,
    borderRadius: 1,
    backgroundColor: Colors.sage,
  },
  sectionDividerText: {
    flex: 1,
    fontFamily: Fonts.lora.bold,
    fontSize: 18,
    color: Colors.text,
  },
  coverHeader: {alignItems: 'center', marginTop: 10, marginBottom: 22},
  coverHeading: {fontSize: 16, color: Colors.text},
  coverIntro: {
    alignItems: 'center',
    paddingHorizontal: 14,
    marginBottom: 24,
  },
  coverSavedIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.sage,
    marginBottom: 14,
  },
  coverSavedLabel: {
    fontSize: 10,
    letterSpacing: 2,
    color: Colors.sage,
  },
  coverWhatTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 29,
    lineHeight: 36,
    color: Colors.text,
    marginTop: 8,
    textAlign: 'center',
  },
  coverSubtitle: {
    fontSize: 14,
    lineHeight: 22,
    color: Colors.textGray,
    marginTop: 8,
    textAlign: 'center',
  },
  coverCard: {
    backgroundColor: Colors.cardBackground,
    borderRadius: 24,
    padding: 20,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    shadowColor: Colors.text,
    shadowOpacity: 0.05,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 5},
    elevation: 2,
  },
  coverCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  coverCardIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.anchorBlueLight,
  },
  coverCardHeaderCopy: {
    flex: 1,
  },
  coverSermonTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 22,
    lineHeight: 28,
    color: Colors.text,
    marginTop: 6,
  },
  coverDate: {
    fontSize: 11,
    lineHeight: 16,
    color: Colors.textGray,
    marginTop: 3,
  },
  coverDetail: {
    fontSize: 13,
    lineHeight: 20,
    color: Colors.textGray,
    marginTop: 4,
  },
  coverStats: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 20,
  },
  coverStatItem: {
    width: '48%',
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: Colors.anchorBlueLight,
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  coverStatIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.cardBackground,
  },
  coverStatCopy: {
    flex: 1,
  },
  coverStatNumber: {
    fontSize: 18,
    lineHeight: 21,
    color: Colors.text,
  },
  coverStatLabel: {
    fontSize: 10.5,
    color: Colors.textGray,
    marginTop: 2,
  },
  coverShowMore: {
    alignSelf: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginTop: 12,
  },
  coverShowMoreText: {
    fontSize: 13,
    color: Colors.sage,
  },
  lineCaptured: {
    fontFamily: Fonts.lora.bold,
    fontSize: 17,
    lineHeight: 25,
    color: Colors.text,
    marginTop: 6,
  },
  coverQuoteCard: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 14,
    padding: 18,
    borderRadius: 20,
    backgroundColor: Colors.anchorBlueLight,
  },
  coverQuoteIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.cardBackground,
  },
  coverQuoteCopy: {
    flex: 1,
  },
  coverActions: {
    width: '100%',
    alignItems: 'center',
    gap: 8,
    marginTop: 24,
  },
  startReflectingButton: {
    width: '100%',
    minHeight: 54,
    borderRadius: 27,
    backgroundColor: Colors.sage,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    shadowColor: Colors.text,
    shadowOpacity: 0.13,
    shadowRadius: 9,
    shadowOffset: {width: 0, height: 4},
    elevation: 4,
  },
  coverBackButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 18,
  },
  coverBackText: {
    fontSize: 12,
    color: Colors.sage,
  },

  reflectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 16,
    marginBottom: 8,
  },
  reflectionLabel: {
    fontSize: 11,
    letterSpacing: 1,
    color: Colors.sage,
    textTransform: 'uppercase',
  },
  reflectionCounter: {
    fontSize: 13,
    color: Colors.textGray,
    marginTop: 32,
    marginBottom: 8,
    letterSpacing: 0.5,
    textAlign: 'center' as const,
  },
  reflectionProgress: {
    alignSelf: 'center',
    width: 120,
    height: 6,
    borderRadius: 3,
    backgroundColor: Colors.cardBorder,
    overflow: 'hidden' as const,
    marginBottom: 28,
  },
  reflectionProgressFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: Colors.sage,
  },
  reflectionQuestion: {
    fontFamily: Fonts.lora.bold,
    fontSize: 24,
    lineHeight: 30,
    textAlign: 'center',
    color: Colors.text,
    marginTop: 8,
    marginBottom: 4,
    paddingHorizontal: 12,
  },
  reflectionPrompt: {
    fontSize: 14,
    lineHeight: 22,
    textAlign: 'center',
    color: Colors.textGray,
    marginBottom: 4,
    paddingHorizontal: 12,
  },
  reflectionInput: {
    fontFamily: Fonts.regular,
    fontSize: 18,
    lineHeight: 26,
    color: Colors.text,
    paddingTop: 8,
    paddingBottom: 16,
    minHeight: 140,
    textAlignVertical: 'top',
  },
  reflectionFab: {
    position: 'absolute',
    right: 20,
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.sage,
    borderRadius: 20,
    shadowColor: '#29342E',
    shadowOffset: {width: 0, height: 4},
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
    zIndex: 30,
  },

  savedStage: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 28,
    minHeight: 420,
  },
  savedCheckCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 2,
    borderColor: Colors.sage,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 32,
  },
  savedEyebrow: {
    fontSize: 12,
    letterSpacing: 1.5,
    color: Colors.sage,
    textTransform: 'uppercase' as const,
    marginBottom: 12,
  },
  savedTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 36,
    lineHeight: 44,
    textAlign: 'center' as const,
    color: Colors.text,
    marginBottom: 16,
  },
  savedSubtitle: {
    fontSize: 16,
    lineHeight: 24,
    textAlign: 'center' as const,
    color: Colors.textGray,
    marginBottom: 40,
    paddingHorizontal: 8,
  },
  savedCard: {
    width: '100%',
    backgroundColor: Colors.hopeWhite,
    borderRadius: 20,
    padding: 24,
    marginBottom: 28,
    shadowColor: '#29342E',
    shadowOffset: {width: 0, height: 6},
    shadowOpacity: 0.06,
    shadowRadius: 12,
    elevation: 3,
  },
  savedCardEyebrow: {
    fontSize: 11,
    letterSpacing: 1.2,
    color: Colors.sage,
    textTransform: 'uppercase' as const,
    marginBottom: 6,
  },
  savedCardTitle: {
    fontFamily: Fonts.lora.bold,
    fontSize: 24,
    lineHeight: 30,
    color: Colors.text,
    marginBottom: 24,
  },
  savedIncludes: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  savedIncludeItem: {
    flex: 1,
    alignItems: 'center',
  },
  savedIncludeCount: {
    fontSize: 22,
    color: Colors.text,
    marginBottom: 4,
  },
  savedIncludeLabel: {
    fontSize: 13,
    color: Colors.textGray,
  },
  savedIncludeDivider: {
    width: 1,
    height: 32,
    backgroundColor: Colors.cardBorder,
  },
  savedPrimaryButton: {
    width: '100%',
    height: 54,
    borderRadius: 27,
    backgroundColor: Colors.sage,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  savedPrimaryButtonText: {
    fontSize: 16,
    color: Colors.hopeWhite,
  },
  savedSecondaryButton: {
    paddingHorizontal: 24,
    paddingVertical: 8,
  },
  savedSecondaryButtonText: {
    fontSize: 15,
    color: Colors.textGray,
  },
});

export const SermonNotesStyles = styles;

export default SermonNotesScreen;
