import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Alert,
  Animated,
  Easing,
  Keyboard,
  LayoutAnimation,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  UIManager,
  View,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import {BookHeart, Pencil, Trash2} from 'lucide-react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useFloatingKeyboardButton} from '../../hooks/useFloatingKeyboardButton';
import ScriptureReaderModal from '../ScriptureReaderModal';
import HeaderBackButton from '../common/HeaderBackButton';
import ThemedText from '../common/ThemedText';
import {ReflectionQuestionCard} from './shared/ReflectionQuestionCard';
import {
  createJournalPickerEntrance,
  JournalComposerBar,
  JournalPickerMenu,
} from './shared/JournalComposer';
import {JournalBlockEditor} from './shared/JournalBlockEditor';
import JournalTextInput from './shared/JournalTextInput';
import {ScriptureLookupInput} from './shared/ScriptureLookupInput';
import JournalColumnBlock from './shared/JournalColumnBlock';
import JournalNestedBlockEditor from './shared/JournalNestedBlockEditor';
import DraggableJournalBlock from './shared/DraggableJournalBlock';
import JournalPhotoSourcePicker from './shared/JournalPhotoSourcePicker';
import {
  reorderJournalBlock,
  resolveJournalBlockDropIndex,
} from './shared/journalBlockOperations';
import SavedReflectionBlocks from './SavedReflectionBlocks';
import {styles as reflectionEditorStyles} from './reflectionStyles';
import {
  JOURNAL_BLOCK_GAP,
  JOURNAL_BLOCKS,
  JournalBlockIcon,
  createJournalBlock,
  prepareJournalBlocksForSave,
  type JournalBlock,
  type JournalBlockConfig,
} from './shared/journalBlocks';
import {Colors} from '../../theme/colors';
import {Fonts} from '../../theme/fonts';
import {triggerLightHaptic, triggerMediumHaptic} from '../../utils/haptics';
import {
  GUIDED_REFLECTION_PATHS,
  getGuidedReflectionPath,
} from '../../data/guidedReflectionPaths';
import {prepareGuidedReflectionForBlockEditing} from '../../data/guidedReflectionEditing';
import {
  GUIDED_QUESTION_TOPICS,
  questionsForTopic,
  type GuidedQuestionTopic,
} from '../../data/guidedReflectionQuestions';
import {
  clearGuidedReflectionDraft,
  loadGuidedReflectionDraft,
  saveGuidedReflectionDraft,
} from '../../storage/guidedReflectionDraftStorage';
import {
  REFLECTION_NOTE_TYPES,
  GUIDED_REFLECTION_FORMAT,
  createGuidedNoteId,
  emptyGuidedAnswer,
  parseGuidedReflection,
  serializeGuidedReflection,
  type GuidedReflectionNote,
  type GuidedReflectionPayload,
  type GuidedReflectionStepDefinition,
  type GuidedStepAnswer,
} from '../../types/guidedReflection';

if (Platform.OS === 'android') {
  UIManager.setLayoutAnimationEnabledExperimental?.(true);
}

type GuidedReflectionSaveEntry = {
  title: string;
  content: string;
  type: 'guided';
  source: 'guided';
  prompt: string;
  guidedJourney: GuidedReflectionPayload;
  journalBlocks: GuidedReflectionNote[];
};

interface Props {
  selectedDate: string;
  existingContent?: unknown;
  existingPathId?: string;
  entryId?: string;
  isSaving?: boolean;
  onCancel: () => void;
  onCloseJourney?: () => void;
  onDelete?: (entryId: string) => Promise<void> | void;
  onSelectQuestion: (prompt: string, topic: GuidedQuestionTopic) => void;
  onSave: (
    entry: GuidedReflectionSaveEntry,
  ) => Promise<boolean | void> | boolean | void;
  onUpdate?: (
    entry: GuidedReflectionSaveEntry,
  ) => Promise<boolean | void> | boolean | void;
}

const LAST_QUESTION_TOPIC_KEY = 'heart-journal:last-question-topic';
let lastQuestionTopic: GuidedQuestionTopic = 'With God';

const answerHasValue = (answer: GuidedStepAnswer) =>
  Boolean(
    answer.text?.trim() ||
      answer.optionalText?.trim() ||
      answer.selected?.length ||
      Object.values(answer.fields || {}).some(Boolean) ||
      prepareJournalBlocksForSave(answer.notes).length,
  );

function prepareDraftForEditor(draft: GuidedReflectionPayload, steps: readonly GuidedReflectionStepDefinition[]) {
  const prepared = prepareGuidedReflectionForBlockEditing(draft, steps);
  const savedSteps = new Set(prepared.answers.map(answer => answer.stepId));
  const missing = steps.filter(step => !savedSteps.has(step.id));
  return missing.length ? {...prepared, answers: [...prepared.answers, ...missing.map(step => emptyGuidedAnswer(step.id))]} : prepared;
}

const GuidedReflectionExperience: React.FC<Props> = ({
  selectedDate,
  existingContent,
  existingPathId,
  entryId,
  isSaving,
  onCancel,
  onCloseJourney,
  onDelete,
  onSelectQuestion,
  onSave,
  onUpdate,
}) => {
  const insets = useSafeAreaInsets();
  const {bottom: composerBottom, keyboardHeight} =
    useFloatingKeyboardButton(insets.bottom);
  const restored = useMemo(
    () => parseGuidedReflection(existingContent),
    [existingContent],
  );
  const [pathId, setPathId] = useState(
    existingPathId || restored?.pathId || '',
  );
  const chooserLoadedDraft = useRef<{date: string; pathId: string} | null>(null);
  const path = useMemo(() => getGuidedReflectionPath(pathId), [pathId]);
  const [payload, setPayload] = useState<GuidedReflectionPayload | null>(
    restored,
  );
  const savedViewPayload = useMemo(
    () =>
      payload && path
        ? prepareGuidedReflectionForBlockEditing(payload, path.steps)
        : payload,
    [path, payload],
  );
  const [stepIndex, setStepIndex] = useState(() =>
    restored && path
      ? Math.max(
          0,
          path.steps.findIndex(step => step.id === restored.currentStepId),
        )
      : 0,
  );
  const [topic, setTopic] = useState<GuidedQuestionTopic>(lastQuestionTopic);
  const [chooserSection, setChooserSection] = useState<'guided' | 'questions'>('guided');
  const [chooserTransitioning, setChooserTransitioning] = useState(false);
  const [journeyTransitioning, setJourneyTransitioning] = useState(false);
  const chooserPageAnim = useRef(new Animated.Value(0)).current;
  const guideRevealAnims = useRef(
    GUIDED_REFLECTION_PATHS.map(() => new Animated.Value(0)),
  ).current;
  const questionRevealAnims = useRef(
    Array.from(
      {length: 1 + Math.max(...GUIDED_QUESTION_TOPICS.map(item => questionsForTopic(item).length))},
      () => new Animated.Value(0),
    ),
  ).current;
  const [optionalOpen, setOptionalOpen] = useState(false);
  const [notePickerOpen, setNotePickerOpen] = useState(false);
  const [photoSourceOpen, setPhotoSourceOpen] = useState(false);
  const notePickerAnimations = useRef(
    REFLECTION_NOTE_TYPES.map(() => new Animated.Value(0)),
  ).current;
  const notePlusRotation = useRef(new Animated.Value(0)).current;
  const notePickerColorAnim = useRef(new Animated.Value(0)).current;
  const composerEntrance = useRef(new Animated.Value(0)).current;
  const journeyHeaderActionEntrance = useRef(new Animated.Value(0)).current;
  const journeyContentEntrance = useRef(new Animated.Value(0)).current;
  const composerActionAnimations = useRef(
    [0, 1, 2, 3].map(() => new Animated.Value(0)),
  ).current;
  const [noteKind, setNoteKind] = useState<
    (typeof REFLECTION_NOTE_TYPES)[number]['kind'] | null
  >(null);
  const [columnTarget, setColumnTarget] = useState<{
    columnId: string;
    side: 'left' | 'right';
  } | null>(null);
  const [noteText, setNoteText] = useState('');
  const [noteReference, setNoteReference] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [scriptureOpen, setScriptureOpen] = useState(false);
  const [showSavedView, setShowSavedView] = useState(Boolean(restored));
  const [editingSavedJourney, setEditingSavedJourney] = useState(false);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(restored?.entryTitle || '');
  const [titleSaving, setTitleSaving] = useState(false);
  const savedPayloadRef = useRef<GuidedReflectionPayload | null>(restored);
  const primaryInputRef = useRef<TextInput>(null);
  const journeyScrollRef = useRef<ScrollView>(null);
  const noteInputRefs = useRef(new Map<string, TextInput>());
  const noteLayoutsRef = useRef(new Map<string, {y: number; height: number}>());
  const inlineNotesLayoutRef = useRef<{y: number; height: number} | null>(null);
  const pendingFocusNoteIdRef = useRef<string | null>(null);
  const pendingFocusShouldScrollEndRef = useRef(true);
  const keepScrollAtEndRef = useRef(false);
  const keepAtEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    blockId: string;
    fromIndex: number;
    targetIndex: number;
    blockHeight: number;
  } | null>(null);
  const focusNoteInput = useCallback((id: string) => {
    noteInputRefs.current.get(id)?.focus();
  }, []);
  const noteFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteFocusFrameRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (noteFocusFrameRef.current !== null) cancelAnimationFrame(noteFocusFrameRef.current);
    if (noteFocusTimerRef.current) clearTimeout(noteFocusTimerRef.current);
    if (keepAtEndTimerRef.current) clearTimeout(keepAtEndTimerRef.current);
  }, []);
  useEffect(() => {
    if (restored) {
      savedPayloadRef.current = restored;
      setTitleDraft(restored.entryTitle || '');
    }
  }, [restored]);
  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(LAST_QUESTION_TOPIC_KEY)
      .then(savedTopic => {
        if (
          active &&
          savedTopic &&
          GUIDED_QUESTION_TOPICS.includes(savedTopic as GuidedQuestionTopic)
        ) {
          lastQuestionTopic = savedTopic as GuidedQuestionTopic;
          setTopic(lastQuestionTopic);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const chooserAnimations = (section: 'guided' | 'questions') =>
    section === 'guided'
      ? guideRevealAnims
      : questionRevealAnims.slice(0, questionsForTopic(topic).length + 1);
  useEffect(() => {
    if (!path) {
      composerEntrance.setValue(0);
      composerActionAnimations.forEach(animation => animation.setValue(0));
      return;
    }
    composerEntrance.setValue(0);
    composerActionAnimations.forEach(animation => animation.setValue(0));
    Animated.spring(composerEntrance, {
      toValue: 1,
      tension: 80,
      friction: 8,
      useNativeDriver: true,
    }).start();
    composerActionAnimations.forEach((animation, index) => {
      Animated.spring(animation, {
        toValue: 1,
        tension: 80,
        friction: 8,
        delay: (composerActionAnimations.length - 1 - index) * 50,
        useNativeDriver: true,
      }).start();
    });
  }, [composerActionAnimations, composerEntrance, path]);
  useEffect(() => {
    if (!path || !payload || payload.pathId !== path.id) {
      journeyHeaderActionEntrance.setValue(0);
      return;
    }
    journeyHeaderActionEntrance.stopAnimation();
    journeyHeaderActionEntrance.setValue(0);
    requestAnimationFrame(() => {
      Animated.spring(journeyHeaderActionEntrance, {
        toValue: 1,
        tension: 72,
        friction: 8,
        useNativeDriver: true,
      }).start();
    });
  }, [journeyHeaderActionEntrance, path, payload?.pathId]);
  useLayoutEffect(() => {
    if (!path || !payload || payload.pathId !== path.id) {
      journeyContentEntrance.setValue(0);
      return;
    }
    journeyContentEntrance.stopAnimation();
    journeyContentEntrance.setValue(0);
    requestAnimationFrame(() => {
      Animated.spring(journeyContentEntrance, {
        toValue: 1,
        tension: 68,
        friction: 8,
        useNativeDriver: true,
      }).start();
    });
  }, [journeyContentEntrance, path, payload?.pathId, stepIndex]);
  const journeyHeaderActionEntranceStyle = {
    opacity: journeyHeaderActionEntrance.interpolate({
      inputRange: [0, 1],
      outputRange: [0, 1],
      extrapolate: 'clamp',
    }),
    transform: [
      {
        scale: journeyHeaderActionEntrance.interpolate({
          inputRange: [0, 1],
          outputRange: [0.88, 1],
        }),
      },
    ],
  };
  const journeyContentEntranceStyle = {
    opacity: journeyContentEntrance.interpolate({
      inputRange: [0, 1],
      outputRange: [0, 1],
      extrapolate: 'clamp',
    }),
    transform: [
      {
        translateY: journeyContentEntrance.interpolate({
          inputRange: [0, 1],
          outputRange: [18, 0],
        }),
      },
    ],
  };
  const revealChooserItems = (section: 'guided' | 'questions') => {
    const animations = chooserAnimations(section);
    animations.forEach(animation => {
      animation.stopAnimation();
      animation.setValue(0);
    });
    Animated.stagger(
      section === 'questions' ? 65 : 38,
      animations.map(animation =>
        Animated.spring(animation, {
          toValue: 1,
          tension: section === 'questions' ? 72 : 90,
          friction: section === 'questions' ? 7 : 12,
          overshootClamping: false,
          useNativeDriver: true,
        }),
      ),
    ).start(() => {
      animations.forEach(animation => animation.setValue(1));
      requestAnimationFrame(() => setChooserTransitioning(false));
    });
  };
  const chooserRevealStyle = (animation: Animated.Value) => ({
    opacity: animation,
    transform: [
      {
        translateY: animation.interpolate({
          inputRange: [0, 1],
          outputRange: [12, 0],
        }),
      },
    ],
  });
  // Keep visibility independent from the animation value so an interrupted
  // spring can never leave a card faded out.
  const questionRevealStyle = (animation: Animated.Value) => ({
    transform: [
      {
        translateY: animation.interpolate({
          inputRange: [0, 1],
          outputRange: [34, 0],
        }),
      },
      {
        scale: animation.interpolate({
          inputRange: [0, 1],
          outputRange: [0.92, 1],
        }),
      },
    ],
  });
  useEffect(() => {
    if (pathId) {return;}
    chooserPageAnim.stopAnimation();
    chooserPageAnim.setValue(0);
    guideRevealAnims.forEach(animation => {
      animation.stopAnimation();
      animation.setValue(0);
    });
    requestAnimationFrame(() => {
      Animated.parallel([
        Animated.spring(chooserPageAnim, {
          toValue: 1,
          tension: 90,
          friction: 12,
          useNativeDriver: true,
        }),
        Animated.stagger(
          38,
          guideRevealAnims.map(animation =>
            Animated.spring(animation, {
              toValue: 1,
              tension: 90,
              friction: 12,
              useNativeDriver: true,
            }),
          ),
        ),
      ]).start();
    });
  }, [chooserPageAnim, guideRevealAnims, pathId]);
  const changeQuestionTopic = (nextTopic: GuidedQuestionTopic) => {
    triggerLightHaptic();
    if (nextTopic === topic) {return;}
    questionRevealAnims.forEach(animation => {
      animation.stopAnimation();
      animation.setValue(1);
    });
    lastQuestionTopic = nextTopic;
    setTopic(nextTopic);
    void AsyncStorage.setItem(LAST_QUESTION_TOPIC_KEY, nextTopic).catch(() => undefined);
  };
  const expandChooserSection = (section: 'guided' | 'questions') => {
    triggerLightHaptic();
    if (chooserSection === section || chooserTransitioning) {return;}
    setChooserTransitioning(true);
    const outgoing = chooserAnimations(chooserSection);
    outgoing.forEach(animation => animation.stopAnimation());
    Animated.stagger(
      28,
      [...outgoing].reverse().map(animation =>
        Animated.timing(animation, {
          toValue: 0,
          duration: 130,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ),
    ).start(() => {
      LayoutAnimation.configureNext({
        duration: 440,
        create: {
          type: LayoutAnimation.Types.spring,
          property: LayoutAnimation.Properties.opacity,
          springDamping: 0.78,
        },
        update: {
          type: LayoutAnimation.Types.spring,
          springDamping: 0.78,
        },
        delete: {
          type: LayoutAnimation.Types.easeInEaseOut,
          property: LayoutAnimation.Properties.opacity,
          duration: 180,
        },
      });
      requestAnimationFrame(() => {
        setChooserSection(section);
        revealChooserItems(section);
      });
    });
  };
  const closeJourney = () => {
    triggerLightHaptic();
    if (onCloseJourney) onCloseJourney();
    else setPathId('');
  };
  const restoredStepIndex = () => {
    const savedPayload = savedPayloadRef.current || restored;
    return savedPayload && path
      ? Math.max(
          0,
          path.steps.findIndex(step => step.id === savedPayload.currentStepId),
        )
      : 0;
  };
  const editSavedJourney = () => {
    triggerLightHaptic();
    if (savedPayloadRef.current && path) {
      setPayload(
        prepareGuidedReflectionForBlockEditing(
          savedPayloadRef.current,
          path.steps,
        ),
      );
    }
    setEditingSavedJourney(true);
    setOptionalOpen(false);
    setNotePickerOpen(false);
    setColumnTarget(null);
    setStepIndex(0);
    setShowSavedView(false);
  };
  const continueSavedJourney = () => {
    triggerLightHaptic();
    if (savedPayloadRef.current && path) {
      setPayload(
        prepareGuidedReflectionForBlockEditing(
          savedPayloadRef.current,
          path.steps,
        ),
      );
    }
    setEditingSavedJourney(false);
    setStepIndex(restoredStepIndex());
    setShowSavedView(false);
  };
  const returnToSavedJourney = () => {
    triggerLightHaptic();
    if (savedPayloadRef.current) {
      setPayload(savedPayloadRef.current);
      setStepIndex(restoredStepIndex());
    }
    setEditingSavedJourney(false);
    setShowSavedView(true);
  };
  const goToJourneyStep = (nextIndex: number) => {
    if (journeyTransitioning || nextIndex === stepIndex) {return;}
    setJourneyTransitioning(true);
    journeyContentEntrance.stopAnimation();
    Animated.timing(journeyContentEntrance, {
      toValue: 0,
      duration: 120,
      easing: Easing.inOut(Easing.ease),
      useNativeDriver: true,
    }).start(() => {
      requestAnimationFrame(() => {
        setColumnTarget(null);
        setStepIndex(nextIndex);
        setJourneyTransitioning(false);
      });
    });
  };

  useEffect(() => {
    if (!path || restored) {
      return;
    }
    if (chooserLoadedDraft.current?.date === selectedDate && chooserLoadedDraft.current.pathId === path.id) {
      return;
    }
    chooserLoadedDraft.current = null;
    let active = true;
    loadGuidedReflectionDraft(selectedDate, path.id).then(draft => {
      if (active && draft) {
        setPayload(prepareDraftForEditor(draft, path.steps));
        setStepIndex(
          Math.max(
            0,
            path.steps.findIndex(step => step.id === draft.currentStepId),
          ),
        );
      } else if (active) {
        setPayload({
          format: GUIDED_REFLECTION_FORMAT,
          pathId: path.id,
          pathTitle: path.title,
          currentStepId: path.steps[0].id,
          completed: false,
          answers: path.steps.map(step => emptyGuidedAnswer(step.id)),
        });
      }
    });
    return () => {
      active = false;
    };
  }, [path, restored, selectedDate]);

  useEffect(() => {
    if (!payload || payload.completed) {
      return;
    }
    void saveGuidedReflectionDraft(selectedDate, payload);
  }, [payload, selectedDate]);

  const step = path?.steps[stepIndex];
  const mindSpaceOptions = useMemo(() => {
    if (path?.id !== 'mind-feels-full' || !payload) {return [];}
    const spaceAnswer = payload.answers.find(item => item.stepId === 'space');
    if (!spaceAnswer?.selected?.length) {return [];}
    const somethingElseText = spaceAnswer.notes.find(
      note => note.anchorId === 'mind-feels-full:space:something-else',
    )?.text.trim() || spaceAnswer.optionalText?.trim();
    return spaceAnswer.selected.map(option =>
      option === 'Something else' ? somethingElseText || 'Something else' : option,
    );
  }, [path?.id, payload]);
  const skipHeaviestStep = mindSpaceOptions.length === 1;
  const journeyStepCount = path
    ? path.steps.length - (skipHeaviestStep ? 1 : 0)
    : 0;
  const journeyStepPosition = skipHeaviestStep && stepIndex > 1
    ? stepIndex
    : stepIndex + 1;
  const renderedStep = useMemo(() => {
    if (!step || step.id !== 'heaviest' || !mindSpaceOptions.length) {
      return step;
    }
    return {...step, options: mindSpaceOptions};
  }, [mindSpaceOptions, step]);
  const answer =
    payload && step
      ? payload.answers.find(item => item.stepId === step.id) ||
        emptyGuidedAnswer(step.id)
      : null;
  useEffect(() => {
    if (payload && step && payload.currentStepId !== step.id) {
      setPayload({...payload, currentStepId: step.id});
    }
  }, [payload, step]);
  useEffect(() => {
    setSelectedNoteId(null);
    setDragPreview(null);
    noteLayoutsRef.current.clear();
  }, [step?.id]);
  const updateAnswer = (changes: Partial<GuidedStepAnswer>) => {
    if (!payload || !step || !answer) {
      return;
    }
    const next = {...answer, ...changes};
    setPayload({
      ...payload,
      currentStepId: step.id,
      answers: payload.answers.map(item =>
        item.stepId === step.id ? next : item,
      ),
    });
  };
  const topLevelNotes = answer?.notes.filter(note => !note.parentColumnId) || [];
  useEffect(() => {
    const noteId = pendingFocusNoteIdRef.current;
    if (!noteId) {return;}

    const scrollToPendingNote = () => {
      if (pendingFocusShouldScrollEndRef.current) {
        journeyScrollRef.current?.scrollToEnd({animated: true});
        return;
      }
      const pendingNote = answer?.notes.find(note => note.id === noteId);
      const layout = noteLayoutsRef.current.get(
        pendingNote?.parentColumnId || noteId,
      );
      const notesLayout = inlineNotesLayoutRef.current;
      if (layout && notesLayout) {
        journeyScrollRef.current?.scrollTo({
          y: Math.max(0, notesLayout.y + layout.y - 20),
          animated: true,
        });
      } else {
        journeyScrollRef.current?.scrollToEnd({animated: true});
      }
    };

    if (noteFocusFrameRef.current !== null) {
      cancelAnimationFrame(noteFocusFrameRef.current);
    }
    noteFocusFrameRef.current = requestAnimationFrame(() => {
      noteFocusFrameRef.current = null;
      focusNoteInput(noteId);
      scrollToPendingNote();
      if (noteFocusTimerRef.current) clearTimeout(noteFocusTimerRef.current);
      noteFocusTimerRef.current = setTimeout(() => {
        noteFocusTimerRef.current = null;
        focusNoteInput(noteId);
        scrollToPendingNote();
      }, 320);
      pendingFocusNoteIdRef.current = null;
    });
  }, [answer?.notes, answer?.selected, focusNoteInput]);

  const queueInlineNoteFocus = (
    note: GuidedReflectionNote,
    shouldScrollToEnd: boolean,
  ) => {
    pendingFocusNoteIdRef.current = note.id;
    pendingFocusShouldScrollEndRef.current = shouldScrollToEnd;
    keepScrollAtEndRef.current = shouldScrollToEnd;
    if (keepAtEndTimerRef.current) {
      clearTimeout(keepAtEndTimerRef.current);
    }
    keepAtEndTimerRef.current = setTimeout(() => {
      keepScrollAtEndRef.current = false;
      keepAtEndTimerRef.current = null;
    }, 2500);
    setSelectedNoteId(note.id);
  };
  const handleDragNoteStart = (blockId: string) => {
    const fromIndex = topLevelNotes.findIndex(note => note.id === blockId);
    const layout = noteLayoutsRef.current.get(blockId);
    if (fromIndex < 0 || !layout) {return;}
    setDragPreview({
      blockId,
      fromIndex,
      targetIndex: fromIndex,
      blockHeight: layout.height,
    });
  };
  const handleDragNoteMove = (blockId: string, deltaY: number) => {
    const targetIndex = resolveJournalBlockDropIndex(
      topLevelNotes,
      noteLayoutsRef.current,
      blockId,
      deltaY,
    );
    setDragPreview(current =>
      !current || current.blockId !== blockId || current.targetIndex === targetIndex
        ? current
        : {...current, targetIndex},
    );
  };
  const handleDragNoteEnd = (blockId: string, deltaY: number) => {
    const targetIndex = resolveJournalBlockDropIndex(
      topLevelNotes,
      noteLayoutsRef.current,
      blockId,
      deltaY,
    );
    setDragPreview(null);
    const reordered = reorderJournalBlock(topLevelNotes, blockId, targetIndex);
    if (reordered === topLevelNotes || !answer) {return;}
    const topLevelIds = new Set(reordered.map(note => note.id));
    const reorderedNotes = reordered.flatMap(note => [
      note,
      ...answer.notes.filter(child => child.parentColumnId === note.id),
    ]);
    updateAnswer({
      notes: [
        ...reorderedNotes,
        ...answer.notes.filter(
          note => note.parentColumnId && !topLevelIds.has(note.parentColumnId),
        ),
      ],
    });
    setSelectedNoteId(blockId);
  };
  const toggleSelection = (value: string, multiple: boolean) => {
    const selected = answer?.selected || [];
    const alreadySelected = selected.includes(value);
    const nextSelected = multiple
      ? alreadySelected
        ? selected.filter(item => item !== value)
        : [...selected, value]
      : [value];
    const somethingElseAnchor =
      path?.id === 'mind-feels-full' &&
      (step?.id === 'space' || step?.id === 'need') &&
      value === 'Something else'
        ? `mind-feels-full:${step.id}:something-else`
        : null;
    if (somethingElseAnchor && !alreadySelected) {
      const existingWrite = answer?.notes.find(
        note => note.anchorId === somethingElseAnchor,
      );
      if (existingWrite) {
        queueInlineNoteFocus(existingWrite, false);
        updateAnswer({selected: nextSelected});
      } else {
        appendInlineNote(
          'text',
          {anchorId: somethingElseAnchor},
          null,
          {selected: nextSelected},
        );
      }
      return;
    }
    updateAnswer({selected: nextSelected});
  };
  const addNote = () => {
    if (!noteKind || !noteText.trim() || !answer) {
      return;
    }
    const note: GuidedReflectionNote = {
      id: editingNoteId || createGuidedNoteId(),
      kind: noteKind,
      text: noteText.trim(),
      ...(noteReference.trim() ? {reference: noteReference.trim()} : {}),
    };
    updateAnswer({
      notes: editingNoteId
        ? answer.notes.map(item => (item.id === editingNoteId ? note : item))
        : [...answer.notes, note],
    });
    setEditingNoteId(null);
    setNoteKind(null);
    setNoteText('');
    setNoteReference('');
    setNotePickerOpen(false);
  };
  const openNotePicker = () => {
    Keyboard.dismiss();
    notePickerAnimations.forEach(animation => {
      animation.stopAnimation();
      animation.setValue(0);
    });
    setNotePickerOpen(true);
    setTimeout(() => {
      notePlusRotation.stopAnimation();
      notePickerColorAnim.stopAnimation();
      Animated.parallel([
        Animated.timing(notePickerColorAnim, {
          toValue: 1,
          duration: 240,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
        Animated.spring(notePlusRotation, {
          toValue: 1,
          tension: 90,
          friction: 12,
          useNativeDriver: true,
        }),
        createJournalPickerEntrance(notePickerAnimations),
      ]).start();
    }, 80);
  };
  const closeNotePicker = (onComplete?: () => void) => {
    notePickerAnimations.forEach(animation => animation.stopAnimation());
    notePlusRotation.stopAnimation();
    notePickerColorAnim.stopAnimation();
    Animated.parallel([
      Animated.timing(notePickerColorAnim, {
        toValue: 0,
        duration: 240,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: false,
      }),
      Animated.spring(notePlusRotation, {
        toValue: 0,
        tension: 90,
        friction: 12,
        useNativeDriver: true,
      }),
      Animated.stagger(
        28,
        notePickerAnimations.map(animation =>
          Animated.timing(animation, {
            toValue: 0,
            duration: 130,
            useNativeDriver: true,
          }),
        ),
      ),
    ]).start(() => {
      requestAnimationFrame(() => {
        setNotePickerOpen(false);
        onComplete?.();
      });
    });
  };
  const closeNoteEditor = () => {
    setEditingNoteId(null);
    setNoteKind(null);
    setNoteText('');
    setNoteReference('');
    setNotePickerOpen(false);
  };
  const appendInlineNote = (
    kind: (typeof REFLECTION_NOTE_TYPES)[number]['kind'] | 'text',
    extra: Partial<GuidedReflectionNote> = {},
    explicitColumnTarget?: {columnId: string; side: 'left' | 'right'} | null,
    answerChanges: Partial<GuidedStepAnswer> = {},
  ) => {
    if (!answer) {return;}
    const requestedDestination = explicitColumnTarget || columnTarget;
    if (requestedDestination && !JOURNAL_BLOCKS[kind].allowInColumn) {
      return;
    }
    const id = createGuidedNoteId();
    const note: GuidedReflectionNote = {
      ...createJournalBlock(kind, id),
      ...(requestedDestination
        ? {
            parentColumnId: requestedDestination.columnId,
            columnSide: requestedDestination.side,
          }
        : {}),
      ...extra,
    };
    queueInlineNoteFocus(note, !requestedDestination);
    updateAnswer({...answerChanges, notes: [...answer.notes, note]});
    setColumnTarget(
      kind === 'column'
        ? null
        : requestedDestination || null,
    );
  };
  const beginNote = (kind: (typeof REFLECTION_NOTE_TYPES)[number]['kind']) => {
    if (kind === 'photo') {
      setPhotoSourceOpen(true);
      closeNotePicker();
      return;
    }
    closeNotePicker(() => appendInlineNote(kind));
  };
  const beginWrite = () => {
    triggerLightHaptic();
    if (notePickerOpen) closeNotePicker(() => appendInlineNote('text'));
    else appendInlineNote('text');
  };
  const persistJourney = async (
    nextPayload: GuidedReflectionPayload,
    options: {silent?: boolean} = {},
  ) => {
    if (!path) {return false;}
    const saveEntry = options.silent && onUpdate ? onUpdate : onSave;
    const saved = await saveEntry({
      title: nextPayload.entryTitle?.trim() || path.title,
      content: serializeGuidedReflection(nextPayload),
      type: 'guided',
      source: 'guided',
      prompt: path.title,
      guidedJourney: nextPayload,
      journalBlocks: nextPayload.answers.flatMap(item => item.notes),
    });
    if (saved === false) {return false;}
    savedPayloadRef.current = nextPayload;
    setPayload(nextPayload);
    await clearGuidedReflectionDraft(selectedDate, path.id);
    return true;
  };
  const reorderSavedJourneyBlocks = async (
    basePayload: GuidedReflectionPayload,
    stepId: string,
    blocks: JournalBlock[],
  ) => {
    const previousPayload = payload;
    const nextPayload: GuidedReflectionPayload = {
      ...basePayload,
      answers: basePayload.answers.map(item =>
        item.stepId === stepId
          ? {
              ...item,
              notes: prepareJournalBlocksForSave(
                blocks,
              ) as GuidedReflectionNote[],
            }
          : item,
      ),
    };
    setPayload(nextPayload);
    try {
      const saved = await persistJourney(nextPayload, {silent: true});
      if (!saved && previousPayload) {
        setPayload(previousPayload);
      }
    } catch {
      if (previousPayload) {
        setPayload(previousPayload);
      }
      Alert.alert(
        'Could not move response',
        'Your previous response order is still saved. Please try again.',
      );
    }
  };
  const saveJourney = async (completed: boolean) => {
    if (!payload || !path || !step) {
      return;
    }
    const finalPayload = {
      ...payload,
      currentStepId: step.id,
      stoppedAtStepId: completed ? undefined : step.id,
      completed,
      answers: payload.answers.map(item => ({
        ...item,
        notes: prepareJournalBlocksForSave(item.notes),
      })),
    };
    try {
      await persistJourney(finalPayload);
    } catch {
      Alert.alert(
        'Could not save',
        'Your reflection is still saved as a draft. Please try again.',
      );
    }
  };
  const saveJourneyTitle = async () => {
    if (!payload || !path || titleSaving) {return;}
    const nextTitle = titleDraft.trim();
    const nextPayload: GuidedReflectionPayload = {
      ...payload,
      entryTitle: nextTitle && nextTitle !== path.title ? nextTitle : undefined,
    };
    setTitleSaving(true);
    try {
      const saved = await persistJourney(nextPayload, {silent: true});
      if (saved) {
        setTitleDraft(nextPayload.entryTitle || '');
        setTitleEditing(false);
      }
    } catch {
      Alert.alert('Could not rename', 'Please try changing the title again.');
    } finally {
      setTitleSaving(false);
    }
  };
  const saveActiveJourneyTitle = async () => {
    if (!payload || !path || titleSaving) {return;}
    if (restored) {
      await saveJourneyTitle();
      return;
    }
    const nextTitle = titleDraft.trim();
    const nextPayload: GuidedReflectionPayload = {
      ...payload,
      entryTitle: nextTitle && nextTitle !== path.title ? nextTitle : undefined,
    };
    setPayload(nextPayload);
    setTitleDraft(nextPayload.entryTitle || path.title);
    setTitleEditing(false);
    Keyboard.dismiss();
  };

  const deleteSavedJourney = () => {
    if (!entryId || !onDelete) {return;}
    triggerLightHaptic();
    Alert.alert(
      'Delete Guided Reflection',
      'Are you sure you want to delete this guided reflection? This action cannot be undone.',
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            triggerLightHaptic();
            void onDelete(entryId);
          },
        },
      ],
    );
  };

  const openGuidedPath = async (selectedPath: (typeof GUIDED_REFLECTION_PATHS)[number]) => {
    triggerLightHaptic();
    // Flashing-light regression note:
    // Do not set pathId before its payload is ready. When pathId was updated
    // first, the render guard below briefly returned the ivory `styles.screen`
    // while the draft loaded. That produced a full-screen light flash before
    // the green journey sheet appeared. Keep the chooser mounted, resolve the
    // payload, then commit payload + pathId together in the same React batch.
    const savedDraft = await loadGuidedReflectionDraft(
      selectedDate,
      selectedPath.id,
    ).catch(() => null);
    const nextPayload = savedDraft ? prepareDraftForEditor(savedDraft, selectedPath.steps) : {
      format: GUIDED_REFLECTION_FORMAT,
      pathId: selectedPath.id,
      pathTitle: selectedPath.title,
      currentStepId: selectedPath.steps[0].id,
      completed: false,
      answers: selectedPath.steps.map(item => emptyGuidedAnswer(item.id)),
    };
    setStepIndex(
      Math.max(
        0,
        selectedPath.steps.findIndex(item => item.id === nextPayload.currentStepId),
      ),
    );
    setTitleDraft(nextPayload.entryTitle?.trim() || selectedPath.title);
    setTitleEditing(false);
    chooserLoadedDraft.current = {date: selectedDate, pathId: selectedPath.id};
    setPayload(nextPayload);
    setPathId(selectedPath.id);
  };

  if (!pathId) {
    return (
      <View style={[styles.screen, styles.heartJournalChooser]}>
        <View style={[styles.chooserHeader, {top: insets.top + 10}]}>
          <TouchableOpacity
            onPress={() => {
              triggerLightHaptic();
              onCancel();
            }}
            accessibilityRole="button"
            accessibilityLabel="Close Guided Reflection"
            style={styles.chooserClose}>
            <Ionicons name="close" size={18} color={Colors.hopeWhite} />
          </TouchableOpacity>
        </View>
        <Animated.ScrollView
          style={chooserRevealStyle(chooserPageAnim)}
          contentContainerStyle={styles.chooserContent}
          showsVerticalScrollIndicator={false}>
          <View style={styles.chooserBrand}>
            <BookHeart size={17} color="rgba(255, 255, 255, 0.7)" strokeWidth={1.8} />
            <ThemedText weight="semiBold" style={styles.chooserEyebrow}>
              HEART JOURNAL
            </ThemedText>
          </View>
          <ThemedText weight="bold" style={styles.chooserTitle}>
            What would help you reflect today?
          </ThemedText>
          <View style={styles.chooserSectionSwitch}>
            <TouchableOpacity
              style={[
                styles.chooserSectionPill,
                chooserSection === 'guided' && styles.chooserSectionPillActive,
              ]}
              onPress={() => expandChooserSection('guided')}
              accessibilityRole="button"
              accessibilityState={{selected: chooserSection === 'guided'}}>
              <ThemedText
                weight="semiBold"
                style={[
                  styles.chooserSectionLabel,
                  chooserSection === 'guided' && styles.chooserSectionLabelActive,
                ]}>
                Guide me through it
              </ThemedText>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.chooserSectionPill,
                chooserSection === 'questions' && styles.chooserSectionPillActive,
              ]}
              onPress={() => expandChooserSection('questions')}
              accessibilityRole="button"
              accessibilityState={{selected: chooserSection === 'questions'}}>
              <ThemedText
                weight="semiBold"
                style={[
                  styles.chooserSectionLabel,
                  chooserSection === 'questions' && styles.chooserSectionLabelActive,
                ]}>
                Choose a question
              </ThemedText>
            </TouchableOpacity>
          </View>
          {chooserSection === 'guided' && (
            <View>
              {GUIDED_REFLECTION_PATHS.map((item, index) => (
                <Animated.View key={item.id} style={chooserRevealStyle(guideRevealAnims[index])}>
                  <TouchableOpacity
                    style={styles.chooserPathCard}
                    onPress={() => openGuidedPath(item)}
                    accessibilityRole="button"
                    accessibilityLabel={item.title}>
                    <View style={{flex: 1}}>
                      <ThemedText weight="semiBold" style={styles.chooserPathTitle}>
                        {item.title}
                      </ThemedText>
                      <ThemedText style={styles.chooserSupport}>
                        {item.description}
                      </ThemedText>
                    </View>
                    <Ionicons name="arrow-forward" size={18} color={Colors.hopeWhite} />
                  </TouchableOpacity>
                </Animated.View>
              ))}
            </View>
          )}
          {chooserSection === 'questions' && (
            <View>
              <Animated.View style={chooserRevealStyle(questionRevealAnims[0])}>
                <ThemedText weight="semiBold" style={styles.chooserQuestionHeading}>
                  Curated questions
                </ThemedText>
                <ThemedText style={styles.chooserQuestionSupport}>
                  Choose what you want to reflect on, then select a question.
                </ThemedText>
                <ScrollView
                  horizontal
                  style={styles.topicScroller}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.topics}>
                  {GUIDED_QUESTION_TOPICS.map(item => (
                    <TouchableOpacity
                      key={item}
                      onPress={() => changeQuestionTopic(item)}
                      style={[styles.chooserTopic, topic === item && styles.chooserTopicSelected]}
                      accessibilityRole="button"
                      accessibilityState={{selected: topic === item}}>
                      <ThemedText
                        style={[
                          styles.chooserTopicText,
                          topic === item && styles.chooserTopicTextSelected,
                        ]}>
                        {item}
                      </ThemedText>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </Animated.View>
              <View style={styles.questions}>
                {[0, 1].map(column => (
                  <View key={column} style={styles.questionColumn}>
                    {questionsForTopic(topic)
                      .map((question, index) => ({question, index}))
                      .filter(({index}) => index % 2 === column)
                      .map(({question, index}) => (
                        <Animated.View
                          key={question.id}
                          style={[
                            styles.questionRevealItem,
                            questionRevealStyle(questionRevealAnims[index + 1]),
                          ]}>
                          <ReflectionQuestionCard
                            question={question.prompt}
                            onReflect={() => {
                              triggerLightHaptic();
                              onSelectQuestion(question.prompt, topic);
                            }}
                            styles={styles}
                          />
                        </Animated.View>
                      ))}
                  </View>
                ))}
              </View>
            </View>
          )}
        </Animated.ScrollView>
      </View>
    );
  }

  if (!path || !payload || !step || !answer) {
    return <View style={styles.screen} />;
  }
  if (optionalOpen && step.optionalWrite) {
    return (
      <View style={styles.screen}>
        <View style={styles.header}>
          <HeaderBackButton
            onPress={() => {
              triggerLightHaptic();
              setOptionalOpen(false);
            }}
            accessibilityLabel="Back to reflection"
          />
          <ThemedText style={styles.headerTitle}>{path.title}</ThemedText>
          <TouchableOpacity
            onPress={closeJourney}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={styles.close}>
            <Ionicons name="close" size={17} color={Colors.sage} />
          </TouchableOpacity>
        </View>
        <View style={styles.progress}>
          <View
            style={[
              styles.progressFill,
              {width: `${(journeyStepPosition / journeyStepCount) * 100}%`},
            ]}
          />
        </View>
        <View style={styles.focusedWriter}>
          <ThemedText style={styles.eyebrow}>
            {step.optionalWrite.prompt}
          </ThemedText>
          <JournalTextInput
            ref={primaryInputRef}
            autoFocus
            multiline
            style={styles.focusedInput}
            value={answer.optionalText || ''}
            onChangeText={text => updateAnswer({optionalText: text})}
            placeholder="Write here..."
            placeholderTextColor={Colors.textGray}
          />
        </View>
        <View style={styles.focusedFooter}>
          <TouchableOpacity
            onPress={() => {
              triggerLightHaptic();
              setOptionalOpen(false);
            }}
            style={styles.doneButton}
            accessibilityRole="button">
            <ThemedText weight="semiBold" style={styles.continueText}>
              Done
            </ThemedText>
          </TouchableOpacity>
        </View>
      </View>
    );
  }
  if (noteKind) {
    const noteConfig = REFLECTION_NOTE_TYPES.find(item => item.kind === noteKind);
    const placeholder =
      noteKind === 'quote'
        ? 'Write the words you want to remember…'
        : noteKind === 'key'
        ? 'What is the main point?'
        : noteKind === 'remember'
        ? 'What do you not want to forget?'
        : noteKind === 'question'
        ? 'What question do you want to hold?'
        : noteKind === 'response'
        ? 'What response or next step do you want to capture?'
        : noteKind === 'scripture'
        ? 'What stands out to you?'
        : 'Write your note…';
    return (
      <View style={styles.screen}>
        <View style={styles.header}>
          <HeaderBackButton
            onPress={() => {
              triggerLightHaptic();
              closeNoteEditor();
            }}
            accessibilityLabel="Back to reflection"
          />
          <ThemedText style={styles.headerTitle}>{path.title}</ThemedText>
          <TouchableOpacity
            onPress={closeJourney}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={styles.close}>
            <Ionicons name="close" size={17} color={Colors.sage} />
          </TouchableOpacity>
        </View>
        <View style={styles.focusedWriter}>
          <View style={styles.semanticHeading}>
            <Ionicons
              name={noteConfig?.icon as any}
              size={18}
              color={Colors.sage}
            />
            <ThemedText style={styles.eyebrow}>
              {noteConfig?.label.toUpperCase()}
            </ThemedText>
          </View>
          {(noteKind === 'scripture' || noteKind === 'quote') && (
            <JournalTextInput
              style={styles.referenceInput}
              value={noteReference}
              onChangeText={setNoteReference}
              placeholder={
                noteKind === 'scripture'
                  ? 'Scripture reference'
                  : 'Attribution (optional)'
              }
              placeholderTextColor={Colors.textGray}
            />
          )}
          <JournalTextInput
            ref={primaryInputRef}
            autoFocus
            multiline
            style={styles.focusedInput}
            value={noteText}
            onChangeText={setNoteText}
            placeholder={placeholder}
            placeholderTextColor={Colors.textGray}
          />
        </View>
        <View style={styles.focusedFooter}>
          <TouchableOpacity
            onPress={() => {
              triggerLightHaptic();
              closeNoteEditor();
            }}
            style={styles.focusedBack}
            accessibilityRole="button">
            <Ionicons name="chevron-back" size={20} color={Colors.sage} />
          </TouchableOpacity>
          <TouchableOpacity
            disabled={!noteText.trim()}
            onPress={() => {
              triggerLightHaptic();
              addNote();
            }}
            style={[styles.doneButton, !noteText.trim() && {opacity: 0.45}]}
            accessibilityRole="button">
            <ThemedText weight="semiBold" style={styles.continueText}>
              {editingNoteId ? 'Save note' : `Add ${noteConfig?.label}`}
            </ThemedText>
          </TouchableOpacity>
        </View>
      </View>
    );
  }
  const journeyDate = new Date(`${selectedDate}T12:00:00`).toLocaleDateString(
    'en-US',
    {weekday: 'long', month: 'long', day: 'numeric'},
  );
  if (showSavedView) {
    return (
      <View style={styles.journeyScreen}>
        <View style={styles.journeyHeaderBackdrop} />
        <View style={reflectionEditorStyles.header}>
          <ThemedText weight="bold" style={reflectionEditorStyles.title}>{journeyDate}</ThemedText>
          <View style={reflectionEditorStyles.headerActions}>
            <TouchableOpacity
              onPress={editSavedJourney}
              accessibilityRole="button"
              accessibilityLabel="Edit guided reflection"
              hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}
              activeOpacity={0.7}
              style={reflectionEditorStyles.headerPlainButton}>
              <Pencil size={20} color={Colors.sage} strokeWidth={1.7} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={closeJourney}
              accessibilityRole="button"
              accessibilityLabel="Close"
              style={reflectionEditorStyles.headerCloseButton}>
              <Ionicons name="close" size={17} color={Colors.sage} />
            </TouchableOpacity>
          </View>
        </View>
        <View style={reflectionEditorStyles.contentCard}>
        <ScrollView
          contentContainerStyle={styles.savedJourneyContent}
          showsVerticalScrollIndicator={false}>
          <ThemedText style={styles.savedJourneyEyebrow}>GUIDED REFLECTION</ThemedText>
          {titleEditing ? (
            <View style={styles.savedTitleEditor}>
              <ThemedText style={styles.savedTitleEditorLabel}>JOURNAL TITLE</ThemedText>
              <JournalTextInput
                autoFocus
                value={titleDraft}
                onChangeText={setTitleDraft}
                placeholder={path.title}
                placeholderTextColor="rgba(255,255,255,0.45)"
                maxLength={120}
                style={styles.savedTitleInput}
                accessibilityLabel="Guided reflection title"
              />
              <View style={styles.savedTitleActions}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Cancel title change"
                  onPress={() => {
                    triggerLightHaptic();
                    setTitleDraft(payload.entryTitle || '');
                    setTitleEditing(false);
                  }}
                  style={styles.savedTitleAction}>
                  <Ionicons name="close" size={18} color={Colors.hopeWhite} />
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Save title"
                  disabled={titleSaving || isSaving}
                  onPress={() => {
                    triggerLightHaptic();
                    void saveJourneyTitle();
                  }}
                  style={[
                    styles.savedTitleAction,
                    styles.savedTitleSaveAction,
                    (titleSaving || isSaving) && styles.savedTitleActionDisabled,
                  ]}>
                  <Ionicons name="checkmark" size={18} color={Colors.hopeWhite} />
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <>
              <View style={[
                styles.savedTitleRow,
                !payload.entryTitle?.trim() && styles.savedTitleRowSolo,
              ]}>
                <ThemedText weight="bold" style={styles.savedJourneyTitle}>
                  {payload.entryTitle?.trim() || path.title}
                </ThemedText>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Rename guided reflection"
                  onPress={() => {
                    triggerLightHaptic();
                    setTitleDraft(payload.entryTitle?.trim() || path.title);
                    setTitleEditing(true);
                  }}
                  style={styles.savedRenameAction}>
                  <ThemedText weight="semiBold" style={styles.savedRenameText}>Rename</ThemedText>
                </TouchableOpacity>
              </View>
              {payload.entryTitle?.trim() ? (
                <ThemedText style={styles.savedJourneyPath}>
                  GUIDED PATH · {path.title}
                </ThemedText>
              ) : null}
            </>
          )}
          {path.steps.map(savedStep => {
            const savedAnswer = savedViewPayload?.answers.find(
              item => item.stepId === savedStep.id,
            );
            if (!savedAnswer || !answerHasValue(savedAnswer)) {
              return null;
            }
            return (
              <View key={savedStep.id} style={styles.savedSection}>
                <ThemedText style={styles.savedJourneyLabel}>
                  {savedStep.eyebrow}
                </ThemedText>
                <ThemedText weight="semiBold" style={styles.savedJourneyPrompt}>
                  {savedStep.prompt}
                </ThemedText>
                {savedAnswer.selected?.length ? (
                  <View style={styles.savedSelections}>
                    {savedAnswer.selected.map(selection => (
                      <View key={selection} style={styles.savedSelectionPill}>
                        <ThemedText style={styles.savedJourneySelectionText}>{selection}</ThemedText>
                      </View>
                    ))}
                  </View>
                ) : null}
                {savedAnswer.text?.trim() ? (
                  <ThemedText style={styles.savedJourneyQuote}>
                    {savedAnswer.text.trim()}
                  </ThemedText>
                ) : null}
                {Object.entries(savedAnswer.fields || {}).map(
                  ([fieldId, value]) =>
                    value?.trim() ? (
                      <View key={fieldId} style={styles.savedField}>
                        <ThemedText style={styles.savedJourneyFieldLabel}>
                          {savedStep.fields?.find(field => field.id === fieldId)
                            ?.label || fieldId}
                        </ThemedText>
                        <ThemedText style={styles.savedJourneyText}>
                          {value.trim()}
                        </ThemedText>
                      </View>
                    ) : null,
                )}
                {savedAnswer.optionalText?.trim() ? (
                  <ThemedText style={styles.savedJourneyQuote}>
                    {savedAnswer.optionalText.trim()}
                  </ThemedText>
                ) : null}
                {savedStep.scripture ? (
                  <View style={styles.savedScripture}>
                    <Ionicons
                      name="book-outline"
                      size={16}
                      color={Colors.hopeWhite}
                    />
                    <ThemedText style={styles.savedJourneyText}>
                      {savedStep.scripture.reference}
                    </ThemedText>
                  </View>
                ) : null}
                <SavedReflectionBlocks
                  blocks={prepareJournalBlocksForSave(savedAnswer.notes)}
                  onDark
                  onReorderBlocks={blocks =>
                    savedViewPayload
                      ? reorderSavedJourneyBlocks(
                          savedViewPayload,
                          savedStep.id,
                          blocks,
                        )
                      : undefined
                  }
                />
              </View>
            );
          })}
          {!payload.completed ? (
            <TouchableOpacity
              style={styles.continueReflection}
              onPress={continueSavedJourney}
              accessibilityRole="button">
              <ThemedText style={styles.continueText}>
                Continue reflection →
              </ThemedText>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
        </View>
      </View>
    );
  }
  const atLastStep = stepIndex === path.steps.length - 1;
  const canContinue = !step.required || answerHasValue(answer);
  const canWrite = true;
  const goToNextJourneyStep = () => {
    if (stepIndex === 0 && skipHeaviestStep) {
      const heaviestStepId = path.steps[1].id;
      setPayload({
        ...payload,
        answers: payload.answers.map(item =>
          item.stepId === heaviestStepId
            ? {...item, selected: [mindSpaceOptions[0]]}
            : item,
        ),
      });
      goToJourneyStep(2);
      return;
    }
    atLastStep ? saveJourney(true) : goToJourneyStep(stepIndex + 1);
  };
  const renderInlineNotes = () =>
    topLevelNotes.map((note, noteIndex) => {
        const noteType = REFLECTION_NOTE_TYPES.find(item => item.kind === note.kind);
        const config: JournalBlockConfig =
          note.kind === 'text'
            ? {
                label: 'NOTE',
                action: '+ Note',
                placeholder: 'Write a note…',
                icon: noteType?.icon || 'document-text-outline',
              }
            : JOURNAL_BLOCKS[note.kind];
        const updateNote = (changes: Partial<GuidedReflectionNote>) =>
          updateAnswer({
            notes: answer.notes.map(item =>
              item.id === note.id ? {...item, ...changes} : item,
            ),
          });
        const deleteNote = () =>
          updateAnswer({
            notes: answer.notes.filter(
              item => item.id !== note.id && item.parentColumnId !== note.id,
            ),
          });
        const wrapNote = (content: React.ReactNode) => (
          <DraggableJournalBlock
            key={note.id}
            blockId={note.id}
            tone="onDark"
            selected={selectedNoteId === note.id}
            shiftY={(() => {
              if (!dragPreview || dragPreview.blockId === note.id) {return 0;}
              if (
                dragPreview.targetIndex > dragPreview.fromIndex &&
                noteIndex > dragPreview.fromIndex &&
                noteIndex <= dragPreview.targetIndex
              ) {
                return -dragPreview.blockHeight;
              }
              if (
                dragPreview.targetIndex < dragPreview.fromIndex &&
                noteIndex >= dragPreview.targetIndex &&
                noteIndex < dragPreview.fromIndex
              ) {
                return dragPreview.blockHeight;
              }
              return 0;
            })()}
            onSelect={() => {
              setSelectedNoteId(note.id);
              setColumnTarget(null);
            }}
            onLayout={layout => noteLayoutsRef.current.set(note.id, layout)}
            onDragStart={handleDragNoteStart}
            onDragMove={handleDragNoteMove}
            onDragEnd={handleDragNoteEnd}>
            <NoteEntrance delay={noteIndex * 55}>{content}</NoteEntrance>
          </DraggableJournalBlock>
        );

        if (note.kind === 'column') {
          const nestedNotes = answer.notes.filter(
            item => item.parentColumnId === note.id,
          );
          const renderNestedNote = (nestedNote: JournalBlock) => (
            <JournalNestedBlockEditor
              key={nestedNote.id}
              block={nestedNote}
              tone="onDark"
              onFocus={() => {
                setSelectedNoteId(nestedNote.id);
                if (nestedNote.columnSide) {
                  setColumnTarget({
                    columnId: note.id,
                    side: nestedNote.columnSide,
                  });
                }
              }}
              onChange={changes =>
                updateAnswer({
                  notes: answer.notes.map(item =>
                    item.id === nestedNote.id
                      ? {...item, ...(changes as Partial<GuidedReflectionNote>)}
                      : item,
                  ),
                })
              }
              onDelete={() =>
                updateAnswer({
                  notes: answer.notes.filter(item => item.id !== nestedNote.id),
                })
              }
              registerInput={input => {
                if (input) noteInputRefs.current.set(nestedNote.id, input);
                else noteInputRefs.current.delete(nestedNote.id);
              }}
            />
          );
          return wrapNote(
              <JournalColumnBlock
                leftBlocks={nestedNotes.filter(
                  item => item.columnSide === 'left',
                ) as JournalBlock[]}
                rightBlocks={nestedNotes.filter(
                  item => item.columnSide === 'right',
                ) as JournalBlock[]}
                activeSide={
                  columnTarget?.columnId === note.id ? columnTarget.side : null
                }
                tone="onDark"
                renderBlock={renderNestedNote}
                onSelectSide={side => {
                  setSelectedNoteId(note.id);
                  setColumnTarget({columnId: note.id, side});
                }}
                onDelete={deleteNote}
              />,
          );
        }

        return wrapNote(
          <JournalBlockEditor
            block={note as JournalBlock}
            configOverride={note.kind === 'text' ? undefined : config}
            tone="onDark"
            textPlaceholder="Write here…"
            styles={styles}
            registerInput={input => {
              if (input) noteInputRefs.current.set(note.id, input);
              else noteInputRefs.current.delete(note.id);
            }}
            onChange={changes =>
              updateNote(changes as Partial<GuidedReflectionNote>)
            }
            onFocus={() => {
              setSelectedNoteId(note.id);
              setColumnTarget(null);
            }}
            bibleVersion="NASB"
            onCreateSection={title =>
              appendInlineNote('section', {
                text: title,
                sectionSource: 'outline',
              })
            }
            onDelete={keepKeyboard => {
              if (keepKeyboard !== false) triggerLightHaptic();
              deleteNote();
            }}
            onCreateNextAction={
              note.kind === 'action'
                ? () => appendInlineNote('action')
                : undefined
            }
            renderScripture={
              note.kind === 'scripture'
                ? () => (
                    <ScriptureLookupInput
                      value={
                        note.reference ||
                        note.scriptureReference ||
                        note.text
                      }
                      placeholder={config.placeholder}
                      version={note.scriptureVersion || 'NASB'}
                      tone="onDark"
                      style={styles.captureInput}
                      registerInput={input => {
                        if (input) noteInputRefs.current.set(note.id, input);
                        else noteInputRefs.current.delete(note.id);
                      }}
                      onChange={reference =>
                        updateNote({
                          text: reference,
                          reference: undefined,
                          scriptureText: undefined,
                          scriptureReference: undefined,
                          scriptureVersion: undefined,
                        })
                      }
                      onResolved={result =>
                        updateNote({
                          scriptureText: result?.text,
                          scriptureReference: result?.reference,
                          scriptureVersion: result?.version,
                        })
                      }
                    />
                  )
                : undefined
            }
          />,
        );
      });
  return (
    <View style={styles.journeyScreen}>
      <View style={styles.journeyHeaderBackdrop} />
      <View style={reflectionEditorStyles.header}>
        <ThemedText weight="bold" style={reflectionEditorStyles.title}>{journeyDate}</ThemedText>
        <Animated.View style={[reflectionEditorStyles.headerActions, journeyHeaderActionEntranceStyle]}>
          {entryId && onDelete && (
            <TouchableOpacity
              disabled={isSaving}
              onPress={deleteSavedJourney}
              accessibilityRole="button"
              accessibilityLabel="Delete guided reflection"
              hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}
              activeOpacity={0.7}
              style={reflectionEditorStyles.headerPlainButton}>
              <Trash2 size={22} color={Colors.sage} strokeWidth={1.5} />
            </TouchableOpacity>
          )}
          <TouchableOpacity
            onPress={closeJourney}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={reflectionEditorStyles.headerCloseButton}>
            <Ionicons name="close" size={17} color={Colors.sage} />
          </TouchableOpacity>
        </Animated.View>
      </View>
      <View style={reflectionEditorStyles.contentCard}>
      <Animated.View style={[{flex: 1}, journeyContentEntranceStyle]}>
        <View style={styles.journeyContext}>
          <View style={styles.journeyTitleArea}>
            {titleEditing ? (
              <View style={styles.journeyTitleEditor}>
                <ThemedText style={styles.journeyTitleEditorLabel}>
                  JOURNAL TITLE
                </ThemedText>
                <JournalTextInput
                  autoFocus
                  selectTextOnFocus
                  value={titleDraft}
                  onChangeText={setTitleDraft}
                  onSubmitEditing={() => void saveActiveJourneyTitle()}
                  placeholder={path.title}
                  placeholderTextColor="rgba(255,255,255,0.45)"
                  returnKeyType="done"
                  maxLength={120}
                  style={styles.journeyTitleInput}
                  accessibilityLabel="Guided reflection title"
                />
                <View style={styles.journeyTitleActions}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Cancel title change"
                    onPress={() => {
                      triggerLightHaptic();
                      setTitleDraft(payload.entryTitle?.trim() || path.title);
                      setTitleEditing(false);
                      Keyboard.dismiss();
                    }}
                    style={styles.journeyTitleAction}>
                    <Ionicons name="close" size={17} color={Colors.hopeWhite} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Save title"
                    disabled={titleSaving || isSaving}
                    onPress={() => {
                      triggerLightHaptic();
                      void saveActiveJourneyTitle();
                    }}
                    style={[
                      styles.journeyTitleAction,
                      styles.journeyTitleSaveAction,
                      (titleSaving || isSaving) && styles.savedTitleActionDisabled,
                    ]}>
                    <Ionicons name="checkmark" size={17} color={Colors.hopeWhite} />
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <>
                <View style={styles.journeyTitleRow}>
                  <ThemedText weight="semiBold" style={styles.journeyPathTitle}>
                    {payload.entryTitle?.trim() || path.title}
                  </ThemedText>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Rename guided reflection"
                    onPress={() => {
                      triggerLightHaptic();
                      setTitleDraft(payload.entryTitle?.trim() || path.title);
                      setTitleEditing(true);
                    }}
                    style={styles.journeyRenameAction}>
                    <ThemedText weight="semiBold" style={styles.journeyRenameText}>
                      Rename
                    </ThemedText>
                  </TouchableOpacity>
                </View>
                {payload.entryTitle?.trim() ? (
                  <ThemedText style={styles.journeyPathLabel}>
                    GUIDED PATH · {path.title}
                  </ThemedText>
                ) : null}
              </>
            )}
          </View>
          <ThemedText style={styles.journeyStepCount}>{journeyStepPosition} of {journeyStepCount}</ThemedText>
        </View>
        <View style={styles.journeyProgress}>
          <View
            style={[
              styles.journeyProgressFill,
              {width: `${(journeyStepPosition / journeyStepCount) * 100}%`},
            ]}
          />
        </View>
        <ScrollView
          ref={journeyScrollRef}
          contentContainerStyle={[
            styles.stepContent,
            notePickerOpen && styles.stepContentWithNotePicker,
            keyboardHeight > 0 && {
              paddingBottom: keyboardHeight + 80,
            },
          ]}
          scrollIndicatorInsets={{bottom: notePickerOpen ? 300 : 120}}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          onContentSizeChange={() => {
            if (keepScrollAtEndRef.current) {
              journeyScrollRef.current?.scrollToEnd({animated: true});
            }
          }}>
        <ThemedText style={styles.journeyEyebrow}>{step.eyebrow}</ThemedText>
        <ThemedText weight="bold" style={styles.journeyPrompt}>
          {step.prompt}
        </ThemedText>
        <StepInteraction
          key={step.id}
          step={renderedStep || step}
          answer={answer}
          onSelect={value =>
            toggleSelection(value, step.interactionType !== 'single_select')
          }
          onOpenScripture={() => setScriptureOpen(true)}
        />
        {step.optionalWrite && answer.optionalText?.trim() ? (
          <View style={styles.secondaryArea}>
            <View style={styles.optionalPreview}>
              <ThemedText style={styles.savedLabel}>
                {answer.selected?.join(' · ') || step.optionalWrite.label}
              </ThemedText>
              <ThemedText style={styles.savedQuote}>
                {answer.optionalText.trim()}
              </ThemedText>
              <TouchableOpacity
                onPress={() => {
                  triggerLightHaptic();
                  setOptionalOpen(true);
                }}
                accessibilityRole="button"
                accessibilityLabel="Edit optional response">
                <ThemedText style={styles.textAction}>Edit</ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}
        {answer.notes.some(note => !note.parentColumnId) ? (
          <View
            style={styles.inlineNotes}
            onLayout={event => {
              inlineNotesLayoutRef.current = event.nativeEvent.layout;
            }}>
            {renderInlineNotes()}
          </View>
        ) : null}
        </ScrollView>
      </Animated.View>
      </View>
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.floatingComposer,
          {bottom: composerBottom},
        ]}>
        {notePickerOpen && (
          <JournalPickerMenu
            items={REFLECTION_NOTE_TYPES
              .filter(
                item =>
                  !columnTarget || JOURNAL_BLOCKS[item.kind].allowInColumn,
              )
              .map(item => ({
                key: item.kind,
                label: item.label,
                icon: (
                  <JournalBlockIcon
                    config={
                      JOURNAL_BLOCKS[
                        item.kind as keyof typeof JOURNAL_BLOCKS
                      ]
                    }
                    size={16}
                    color={Colors.sage}
                  />
                ),
              }))}
            animations={notePickerAnimations}
            onSelectStart={() => triggerMediumHaptic()}
            onSelect={beginNote}
            tone="onDark"
          />
        )}
        <Animated.View
          style={{
            width: '100%',
            opacity: composerEntrance,
            transform: [
              {
                translateX: composerEntrance.interpolate({
                  inputRange: [0, 1],
                  outputRange: [20, 0],
                }),
              },
            ],
          }}>
          <JournalComposerBar
          onBack={() =>
            {
              if (stepIndex > 0) {
                goToJourneyStep(skipHeaviestStep && stepIndex === 2 ? 0 : stepIndex - 1);
              } else if (restored) {
                editingSavedJourney
                  ? returnToSavedJourney()
                  : setShowSavedView(true);
              } else {
                setPathId('');
              }
            }
          }
            onWrite={beginWrite}
            onAdd={() => {
              triggerLightHaptic();
              if (notePickerOpen) closeNotePicker();
              else openNotePicker();
            }}
            onNext={() => {
              triggerLightHaptic();
              goToNextJourneyStep();
            }}
            addOpen={notePickerOpen}
            plusRotation={notePlusRotation}
            pickerColorAnim={notePickerColorAnim}
            actionAnimations={composerActionAnimations}
            nextIcon={atLastStep ? 'checkmark' : 'chevron-forward'}
            backLabel="Previous step"
            nextLabel={atLastStep ? 'Save reflection' : 'Next step'}
            nextDisabled={!canContinue || isSaving || journeyTransitioning}
            writeDisabled={!canWrite}
            tone="onDark"
          />
        </Animated.View>
      </Animated.View>
      <JournalPhotoSourcePicker
        visible={photoSourceOpen}
        onClose={() => setPhotoSourceOpen(false)}
        onImageSelected={photo => appendInlineNote('photo', {uri: photo.uri})}
      />
      {step.scripture && (
        <ScriptureReaderModal
          visible={scriptureOpen}
          passages={[{reference: step.scripture.reference}]}
          initialIndex={0}
          onClose={() => setScriptureOpen(false)}
        />
      )}
    </View>
  );
};

const StepInteraction = ({
  step,
  answer,
  onSelect,
  onOpenScripture,
}: {
  step: GuidedReflectionStepDefinition;
  answer: GuidedStepAnswer;
  onSelect: (value: string) => void;
  onOpenScripture: () => void;
}) => {
  const itemCount = Math.max(
    1,
    step.options?.length || 0,
    step.interactionType === 'scripture_reflection' ? 2 : 0,
  );
  const itemEntrances = useRef(
    Array.from({length: itemCount}, () => new Animated.Value(0)),
  ).current;
  useEffect(() => {
    itemEntrances.forEach(animation => {
      animation.stopAnimation();
      animation.setValue(0);
    });
    const frame = requestAnimationFrame(() => {
      Animated.stagger(
        55,
        itemEntrances.map(animation =>
          Animated.spring(animation, {
            toValue: 1,
            tension: 72,
            friction: 9,
            useNativeDriver: true,
          }),
        ),
      ).start();
    });
    return () => cancelAnimationFrame(frame);
  }, [itemEntrances]);
  const itemEntranceStyle = (index: number) => ({
    opacity: itemEntrances[index].interpolate({
      inputRange: [0, 1],
      outputRange: [0, 1],
      extrapolate: 'clamp' as const,
    }),
    transform: [
      {
        translateY: itemEntrances[index].interpolate({
          inputRange: [0, 1],
          outputRange: [12, 0],
        }),
      },
    ],
  });
  if (step.interactionType === 'write') return null;
  if (
    step.interactionType === 'single_select' ||
    step.interactionType === 'multi_select'
  )
    return (
      <>
        <View style={styles.options}>
          {step.options?.map((option, index) => {
            const selected = answer.selected?.includes(option);
            return (
              <Animated.View key={option} style={itemEntranceStyle(index)}>
              <TouchableOpacity
                onPress={() => {
                  triggerLightHaptic();
                  onSelect(option);
                }}
                style={[styles.option, selected && styles.optionSelected]}
                accessibilityRole="button"
                accessibilityState={{selected}}
                accessibilityLabel={option}>
                <ThemedText
                  style={[
                    styles.optionText,
                    selected && styles.optionTextSelected,
                  ]}>
                  {option}
                </ThemedText>
                {selected && (
                  <Ionicons name="checkmark" size={16} color={Colors.hopeWhite} />
                )}
              </TouchableOpacity>
              </Animated.View>
            );
          })}
        </View>
      </>
    );
  if (step.interactionType === 'scripture_reflection' && step.scripture)
    return (
      <>
        <Animated.View style={itemEntranceStyle(0)}>
        <TouchableOpacity
          style={styles.scripture}
          onPress={() => {
            triggerLightHaptic();
            onOpenScripture();
          }}
          accessibilityRole="button"
          accessibilityLabel={`Read ${step.scripture.reference}`}>
          <Ionicons name="book-outline" size={20} color={Colors.sage} />
          <ThemedText weight="semiBold" style={styles.scriptureRef}>
            {step.scripture.reference}
          </ThemedText>
          <Ionicons name="arrow-forward" size={17} color={Colors.sage} />
        </TouchableOpacity>
        </Animated.View>
        <Animated.View style={itemEntranceStyle(1)}>
        <ThemedText style={styles.inputLabel}>
          {step.scripture.question.toUpperCase()}
        </ThemedText>
        </Animated.View>
      </>
    );
  return null;
};

const NoteEntrance = ({
  children,
  delay,
}: {
  children: React.ReactNode;
  delay: number;
}) => {
  const entrance = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    entrance.setValue(0);
    Animated.spring(entrance, {
      toValue: 1,
      tension: 76,
      friction: 9,
      delay,
      useNativeDriver: true,
    }).start();
  }, [delay, entrance]);
  return (
    <Animated.View
      style={{
        opacity: entrance.interpolate({
          inputRange: [0, 1],
          outputRange: [0, 1],
          extrapolate: 'clamp',
        }),
        transform: [
          {translateY: entrance.interpolate({inputRange: [0, 1], outputRange: [14, 0]})},
        ],
      }}>
      {children}
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: Colors.lightBackground},
  // Keep green as the first opaque paint so changing from the chooser to a
  // journey cannot expose a full-screen ivory frame. The separate backdrop
  // retains the original ivory header and rounded-corner reveal.
  journeyScreen: {flex: 1, backgroundColor: Colors.sage},
  journeyHeaderBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '50%',
    backgroundColor: Colors.lightBackground,
  },
  journeyContext: {
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  journeyTitleArea: {flex: 1, minWidth: 0, paddingRight: 14},
  journeyTitleRow: {flexDirection: 'row', alignItems: 'center', gap: 10},
  journeyPathTitle: {color: Colors.hopeWhite, fontSize: 14, flexShrink: 1},
  journeyRenameAction: {
    minHeight: 28,
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  journeyRenameText: {
    color: 'rgba(255,255,255,0.76)',
    fontSize: 11,
  },
  journeyPathLabel: {
    color: 'rgba(255,255,255,0.56)',
    fontFamily: Fonts.semiBold,
    fontSize: 9,
    letterSpacing: 1.1,
    marginTop: 4,
  },
  journeyTitleEditor: {paddingBottom: 2},
  journeyTitleEditorLabel: {
    color: 'rgba(255,255,255,0.62)',
    fontFamily: Fonts.semiBold,
    fontSize: 9,
    letterSpacing: 1.2,
    marginBottom: 5,
  },
  journeyTitleInput: {
    color: Colors.hopeWhite,
    fontFamily: Fonts.semiBold,
    fontSize: 17,
    lineHeight: 23,
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.32)',
  },
  journeyTitleActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 7,
    marginTop: 9,
  },
  journeyTitleAction: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  journeyTitleSaveAction: {backgroundColor: 'rgba(255,255,255,0.14)'},
  journeyTitleActionText: {color: Colors.hopeWhite, fontSize: 11},
  journeyStepCount: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: 11,
    lineHeight: 20,
  },
  journeyProgress: {height: 2, backgroundColor: 'rgba(255,255,255,0.18)'},
  journeyProgressFill: {height: 2, backgroundColor: Colors.hopeWhite},
  journeyEyebrow: {
    color: 'rgba(255,255,255,0.68)',
    fontFamily: Fonts.semiBold,
    fontSize: 11,
    letterSpacing: 2.2,
    marginBottom: 10,
  },
  journeyPrompt: {
    color: Colors.hopeWhite,
    fontSize: 25,
    lineHeight: 33,
    marginBottom: 24,
  },
  heartJournalChooser: {backgroundColor: Colors.sage},
  chooserHeader: {
    position: 'absolute',
    right: 20,
    zIndex: 10,
  },
  chooserClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chooserContent: {
    paddingHorizontal: 24,
    paddingTop: 96,
    paddingBottom: 60,
  },
  chooserEyebrow: {
    color: 'rgba(255, 255, 255, 0.7)',
    fontSize: 12,
    letterSpacing: 2.4,
    textAlign: 'center',
  },
  chooserBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    marginBottom: 12,
  },
  chooserTitle: {
    color: Colors.hopeWhite,
    fontSize: 30,
    lineHeight: 38,
    marginBottom: 32,
    textAlign: 'center',
  },
  chooserSectionLabel: {
    color: Colors.hopeWhite,
    fontSize: 12,
    textAlign: 'center',
  },
  chooserSectionLabelActive: {color: Colors.hopeWhite},
  chooserSectionSwitch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 18,
  },
  chooserSectionPill: {
    flex: 1,
    minHeight: 42,
    paddingHorizontal: 10,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.32)',
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chooserSectionPillActive: {
    backgroundColor: Colors.darkBackground,
    borderColor: Colors.sageMuted,
  },
  chooserPathCard: {
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    borderRadius: 20,
    padding: 17,
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  chooserPathTitle: {color: Colors.hopeWhite, fontSize: 16},
  chooserSupport: {
    color: 'rgba(255, 255, 255, 0.7)',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 3,
  },
  chooserQuestionHeading: {
    color: Colors.hopeWhite,
    fontSize: 17,
    marginBottom: 4,
    textAlign: 'center',
  },
  chooserQuestionSupport: {
    color: 'rgba(255, 255, 255, 0.66)',
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 14,
    textAlign: 'center',
  },
  chooserTopic: {
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  chooserTopicSelected: {
    backgroundColor: Colors.darkBackground,
    borderColor: Colors.sageMuted,
  },
  chooserTopicText: {color: Colors.hopeWhite, fontSize: 12},
  chooserTopicTextSelected: {color: Colors.hopeWhite},
  promptCard: {
    width: '100%',
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    borderRadius: 30,
    padding: 18,
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    overflow: 'hidden',
  },
  promptTextContainer: {
    width: '100%',
    maxWidth: '100%',
    flexGrow: 1,
    flexShrink: 1,
    alignSelf: 'stretch',
  },
  promptCardText: {
    color: Colors.hopeWhite,
    fontSize: 16,
    lineHeight: 24,
    textAlign: 'left',
    marginBottom: 16,
    fontWeight: '500',
    letterSpacing: 0.15,
    width: '100%',
    maxWidth: '100%',
    flexShrink: 1,
  },
  reflectLabel: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: Colors.hopeWhite,
    borderRadius: 20,
    paddingVertical: 10,
    paddingHorizontal: 24,
    minWidth: 120,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    marginTop: 'auto',
  },
  buttonIcon: {marginRight: 8},
  reflectLabelText: {
    color: Colors.hopeWhite,
    fontSize: 15,
    letterSpacing: 0.5,
    textAlign: 'center',
    opacity: 0.9,
  },
  lockIconContainer: {},
  questionRevealItem: {
    width: '100%',
    minWidth: 0,
    flexShrink: 1,
  },
  header: {
    paddingHorizontal: 18,
    paddingTop: 54,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  close: {
    width: 42,
    height: 42,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.cardBackground,
  },
  headerTitle: {
    color: Colors.text,
    fontFamily: Fonts.semiBold,
    fontSize: 14,
    flex: 1,
    textAlign: 'center',
  },
  homeContent: {padding: 24, paddingBottom: 60},
  savedContent: {padding: 24, paddingBottom: 60},
  savedJourneyContent: {padding: 24, paddingBottom: 80},
  savedJourneyEyebrow: {
    color: 'rgba(255,255,255,0.68)',
    fontFamily: Fonts.semiBold,
    fontSize: 11,
    letterSpacing: 2.2,
    marginBottom: 10,
  },
  savedJourneyTitle: {
    color: Colors.hopeWhite,
    fontSize: 30,
    lineHeight: 38,
    flex: 1,
  },
  savedTitleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 8,
  },
  savedTitleRowSolo: {marginBottom: 30},
  savedRenameAction: {
    minHeight: 38,
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  savedRenameText: {
    color: 'rgba(255,255,255,0.78)',
    fontSize: 12,
  },
  savedJourneyPath: {
    color: 'rgba(255,255,255,0.62)',
    fontFamily: Fonts.semiBold,
    fontSize: 10,
    letterSpacing: 1.4,
    marginBottom: 30,
  },
  savedTitleEditor: {marginBottom: 30},
  savedTitleEditorLabel: {
    color: 'rgba(255,255,255,0.62)',
    fontFamily: Fonts.semiBold,
    fontSize: 10,
    letterSpacing: 1.4,
    marginBottom: 8,
  },
  savedTitleInput: {
    color: Colors.hopeWhite,
    fontFamily: Fonts.bold,
    fontSize: 26,
    lineHeight: 34,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.32)',
  },
  savedTitleActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 12,
  },
  savedTitleAction: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
  },
  savedTitleSaveAction: {
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  savedTitleActionDisabled: {opacity: 0.5},
  savedTitleActionText: {
    color: Colors.hopeWhite,
    fontSize: 12,
  },
  savedJourneyLabel: {
    color: 'rgba(255,255,255,0.62)',
    fontFamily: Fonts.semiBold,
    fontSize: 10,
    letterSpacing: 1.5,
    marginBottom: 8,
  },
  savedJourneyPrompt: {
    color: Colors.hopeWhite,
    fontSize: 18,
    lineHeight: 25,
    marginBottom: 12,
  },
  savedJourneyText: {color: Colors.hopeWhite, fontSize: 15, lineHeight: 23},
  savedJourneyQuote: {
    color: Colors.hopeWhite,
    fontFamily: Fonts.lora.regular,
    fontStyle: 'italic',
    fontSize: 16,
    lineHeight: 25,
    marginTop: 7,
  },
  savedJourneyFieldLabel: {color: 'rgba(255,255,255,0.58)', fontSize: 11, marginBottom: 3},
  savedJourneySelectionText: {color: Colors.hopeWhite, fontSize: 12},
  savedJourneyNote: {
    marginTop: 10,
    padding: 12,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  savedJourneyNoteKind: {color: 'rgba(255,255,255,0.65)', fontSize: 9, letterSpacing: 1.3},
  savedJourneyNoteText: {color: Colors.hopeWhite, fontSize: 14, lineHeight: 20, marginTop: 4},
  savedJourneySupport: {color: 'rgba(255,255,255,0.62)', fontSize: 12, lineHeight: 18, marginTop: 3},
  eyebrow: {
    color: Colors.sage,
    fontFamily: Fonts.semiBold,
    fontSize: 11,
    letterSpacing: 2.2,
    marginBottom: 10,
  },
  homeTitle: {
    color: Colors.text,
    fontSize: 30,
    lineHeight: 38,
    marginBottom: 32,
  },
  savedSection: {
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.18)',
    paddingVertical: 18,
  },
  savedLabel: {
    color: Colors.sage,
    fontFamily: Fonts.semiBold,
    fontSize: 10,
    letterSpacing: 1.5,
    marginBottom: 8,
  },
  savedPrompt: {
    color: Colors.text,
    fontSize: 18,
    lineHeight: 25,
    marginBottom: 12,
  },
  savedSelections: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
    marginBottom: 10,
  },
  savedSelectionPill: {
    borderRadius: 16,
    paddingHorizontal: 11,
    paddingVertical: 7,
    backgroundColor: Colors.darkBackground,
    borderWidth: 1,
    borderColor: Colors.sageMuted,
  },
  savedSelectionText: {color: Colors.sage, fontSize: 12},
  savedText: {color: Colors.text, fontSize: 15, lineHeight: 23},
  savedQuote: {
    color: Colors.text,
    fontFamily: Fonts.lora.regular,
    fontStyle: 'italic',
    fontSize: 16,
    lineHeight: 25,
    marginTop: 7,
  },
  savedField: {marginTop: 10},
  savedFieldLabel: {color: Colors.textGray, fontSize: 11, marginBottom: 3},
  savedScripture: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
  },
  continueReflection: {
    backgroundColor: Colors.sage,
    borderRadius: 24,
    paddingHorizontal: 20,
    paddingVertical: 14,
    alignSelf: 'flex-start',
    marginTop: 8,
  },
  sectionLabel: {
    color: Colors.sage,
    fontFamily: Fonts.semiBold,
    fontSize: 11,
    letterSpacing: 1.8,
    marginTop: 18,
    marginBottom: 12,
  },
  pathCard: {
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    backgroundColor: Colors.cardBackground,
    borderRadius: 18,
    padding: 17,
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  pathTitle: {color: Colors.text, fontSize: 16},
  support: {color: Colors.textGray, fontSize: 12, lineHeight: 18, marginTop: 3},
  questionHeading: {color: Colors.text, fontSize: 17, marginBottom: 12},
  topicScroller: {marginHorizontal: -24},
  topics: {
    gap: 8,
    paddingHorizontal: 24,
    paddingBottom: 12,
  },
  topic: {
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  topicSelected: {backgroundColor: Colors.sage, borderColor: Colors.sage},
  topicText: {color: Colors.sage, fontSize: 12},
  topicTextSelected: {color: Colors.hopeWhite},
  questions: {flexDirection: 'row', alignItems: 'flex-start', gap: 10},
  questionColumn: {flex: 1, minWidth: 0, gap: 10},
  questionCard: {
    width: '48%',
    minHeight: 190,
    backgroundColor: Colors.sage,
    borderRadius: 18,
    padding: 16,
    justifyContent: 'space-between',
  },
  questionText: {color: Colors.hopeWhite, fontSize: 15, lineHeight: 22},
  reflectButton: {
    borderWidth: 1,
    borderColor: Colors.hopeWhite,
    borderRadius: 20,
    minHeight: 40,
    paddingHorizontal: 14,
    flexDirection: 'row',
    gap: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reflectButtonText: {color: Colors.hopeWhite, fontSize: 12},
  progress: {height: 2, backgroundColor: Colors.cardBorder},
  progressFill: {height: 2, backgroundColor: Colors.sage},
  stepContent: {padding: 24, paddingBottom: 180},
  stepContentWithNotePicker: {paddingBottom: 410},
  stepPrompt: {
    color: Colors.text,
    fontSize: 25,
    lineHeight: 33,
    marginBottom: 24,
  },
  input: {
    borderWidth: 0,
    backgroundColor: 'transparent',
    paddingHorizontal: 0,
    paddingVertical: 12,
    color: Colors.hopeWhite,
    fontFamily: Fonts.regular,
    fontSize: 15,
    minHeight: 72,
    textAlignVertical: 'top',
  },
  smallInput: {
    borderBottomWidth: 0,
    paddingVertical: 12,
    color: Colors.text,
    marginBottom: 12,
  },
  inputLabel: {
    color: 'rgba(255,255,255,0.7)',
    fontFamily: Fonts.semiBold,
    fontSize: 10,
    letterSpacing: 1.3,
    marginTop: 18,
    marginBottom: 8,
  },
  options: {flexDirection: 'row', flexWrap: 'wrap', gap: 9},
  option: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
    borderRadius: 22,
    paddingHorizontal: 15,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  optionSelected: {backgroundColor: Colors.darkBackground, borderColor: Colors.sageMuted},
  optionText: {color: Colors.hopeWhite, fontSize: 13},
  optionTextSelected: {color: Colors.hopeWhite},
  fields: {gap: 5},
  secondaryArea: {marginTop: 18},
  inlineNotes: {marginTop: 18},
  optionalPreview: {
    borderLeftWidth: 2,
    borderLeftColor: Colors.sage,
    paddingLeft: 13,
  },
  textAction: {
    color: Colors.sage,
    fontFamily: Fonts.semiBold,
    fontSize: 13,
    paddingVertical: 12,
  },
  capture: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    borderRadius: 14,
    padding: 12,
    marginBottom: JOURNAL_BLOCK_GAP,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  textCapture: {backgroundColor: 'rgba(255,255,255,0.1)'},
  keyCapture: {
    backgroundColor: 'rgba(255,255,255,0.14)',
    borderLeftWidth: 3,
    borderLeftColor: Colors.hopeWhite,
  },
  quoteCapture: {backgroundColor: 'rgba(255,255,255,0.1)'},
  rememberCapture: {backgroundColor: 'rgba(255,255,255,0.12)'},
  scriptureCapture: {backgroundColor: 'rgba(255,255,255,0.12)'},
  responseCapture: {backgroundColor: 'rgba(255,255,255,0.14)'},
  questionCapture: {backgroundColor: 'rgba(255,255,255,0.08)'},
  captureHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  captureLabelRow: {flexDirection: 'row', alignItems: 'center', gap: 6},
  captureLabel: {
    fontSize: 10,
    letterSpacing: 1.2,
    color: 'rgba(255,255,255,0.78)',
  },
  captureInput: {
    minHeight: 54,
    paddingTop: 9,
    fontFamily: Fonts.regular,
    fontSize: 14,
    lineHeight: 21,
    color: Colors.hopeWhite,
    textAlignVertical: 'top',
  },
  serifInput: {fontFamily: Fonts.lora.regular, fontSize: 15},
  secondaryInput: {
    paddingTop: 7,
    fontFamily: Fonts.regular,
    fontSize: 12,
    lineHeight: 18,
    color: 'rgba(255,255,255,0.72)',
  },
  freeText: {
    minHeight: 44,
    paddingHorizontal: 0,
    paddingVertical: 6,
    marginBottom: 6,
    color: Colors.hopeWhite,
    fontFamily: Fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    textAlignVertical: 'top',
  },
  note: {
    marginTop: 10,
    borderLeftWidth: 2,
    borderLeftColor: Colors.sage,
    padding: 12,
    backgroundColor: Colors.cardBackground,
    flexDirection: 'row',
  },
  noteKind: {color: Colors.sage, fontSize: 9, letterSpacing: 1.3},
  noteText: {color: Colors.text, fontSize: 14, lineHeight: 20, marginTop: 4},
  scripture: {
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    backgroundColor: Colors.cardBackground,
    borderRadius: 16,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  scriptureRef: {flex: 1, color: Colors.sage},
  floatingComposer: {
    position: 'absolute',
    left: 18,
    right: 18,
    zIndex: 30,
    elevation: 30,
    alignItems: 'flex-end',
  },
  continue: {
    backgroundColor: Colors.sage,
    borderRadius: 22,
    paddingHorizontal: 20,
    paddingVertical: 13,
    alignSelf: 'flex-end',
  },
  continueText: {color: Colors.hopeWhite},
  focusedWriter: {flex: 1, padding: 24},
  focusedInput: {
    flex: 1,
    color: Colors.text,
    fontFamily: Fonts.regular,
    fontSize: 18,
    lineHeight: 28,
    textAlignVertical: 'top',
    padding: 0,
  },
  focusedFooter: {
    padding: 20,
    paddingBottom: 30,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 10,
  },
  focusedBack: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.cardBackground,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneButton: {
    minHeight: 48,
    borderRadius: 24,
    backgroundColor: Colors.sage,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  semanticHeading: {flexDirection: 'row', alignItems: 'center', gap: 8},
  referenceInput: {
    borderBottomWidth: 0,
    backgroundColor: 'transparent',
    color: Colors.text,
    fontFamily: Fonts.regular,
    fontSize: 16,
    paddingVertical: 14,
    marginBottom: 18,
  },
});

export default GuidedReflectionExperience;
