import React from 'react';
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Alert, Image, Modal, Platform} from 'react-native';
import SermonNotesScreen from '../SermonNotesScreen';
import SermonNotesDetailScreen from '../SermonNotesDetailScreen';
import {useFocusEffect} from '@react-navigation/native';
import {
  createLocalReflection,
  deleteLocalReflection,
  getLocalReflection,
  getLocalReflections,
  updateLocalReflection,
} from '../../storage/reflectionStorage';
import {
  loadSessionNotesDraft,
  saveSessionNotesDraft,
  type SessionNotesDraftInput,
} from '../../storage/sessionNotesDraftStorage';
import {pickImageFromSource} from '../../services/avatarService';
import JournalPhotoSourcePicker from '../../components/journal/shared/JournalPhotoSourcePicker';
import {
  retainJournalPhoto,
  resolveJournalPhoto,
} from '../../storage/journalManagedPhoto';

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: jest.fn(),
  useNavigation: () => ({}),
  useRoute: () => ({
    params: {reflectionId: 'saved-note', selectedDate: '2026-11-25'},
  }),
}));
jest.mock(
  '../../components/journal/shared/DraggableJournalBlock',
  () => require('react-native').View,
);
jest.mock('react-native-share', () => ({}));
jest.mock('react-native-html-to-pdf', () => ({}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('react-native-sound', () =>
  Object.assign(jest.fn(), {setCategory: jest.fn()}),
);
jest.mock('lucide-react-native', () => ({
  FileText: 'FileText',
  Leaf: 'Leaf',
  Pencil: 'Pencil',
  Sparkles: 'Sparkles',
  Trash2: 'Trash2',
}));
jest.mock('../../components/BibleCopyrightModal', () => ({
  BibleCopyrightModal: () => null,
}));
jest.mock('../../components/ScriptureReaderModal', () => () => null);
jest.mock('../../components/TruthToCarryShareComposer', () => () => null);
jest.mock('../../components/ShareDropdownModal', () => () => null);
jest.mock('../../services/scriptureReaderService', () => ({}));
jest.mock('../../services/network/networkManager', () => ({
  useNetworkStore: () => false,
}));
jest.mock('../../services/faithfulRhythmService', () => ({}));
jest.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({currentFont: 'lexend'}),
}));
jest.mock('../../context/ScrollContext', () => ({
  useScroll: () => ({collapsedTabBarCenterY: null}),
}));
jest.mock('../../context/IndustryStandardAuthContext', () => ({
  useAuth: () => ({user: null, preferences: {}}),
}));
jest.mock('../../storage/reflectionStorage', () => ({
  getLocalReflection: jest.fn(),
  getLocalReflections: jest.fn(),
  updateLocalReflection: jest.fn(),
  createLocalReflection: jest.fn(),
  deleteLocalReflection: jest.fn(),
}));
jest.mock('../../services/avatarService', () => ({
  pickImageFromSource: jest.fn(),
}));
jest.mock('../../storage/journalManagedPhoto', () => ({
  ...jest.requireActual('../../storage/journalManagedPhoto'),
  retainJournalPhoto: jest.fn(),
  resolveJournalPhoto: jest.fn(),
}));

const originalPlatform = Platform.OS;
afterEach(() => {
  Platform.OS = originalPlatform;
  jest.clearAllMocks();
});

it.each(['ios', 'android'] as const)(
  'reopens a Session Notes draft after replacing a missing photo on %s',
  async platform => {
    Platform.OS = platform;
    const values = new Map<string, string>();
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async key => values.get(key) ?? null);
    jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
      values.set(key, value);
    });
    const blocks = [
      {kind: 'text', id: 'before', text: 'First note'},
      {
        kind: 'photo',
        id: 'photo',
        text: 'Original caption',
        uri: 'file:///missing.png',
      },
      {kind: 'text', id: 'after', text: 'Last note'},
    ];
    jest.mocked(getLocalReflection).mockResolvedValue({
      id: 'note',
      title: 'Test session',
      type: 'sermon',
      selected_date: '2026-11-25',
      created_at: '2026-01-01T00:00:00.000Z',
      metadata: {},
      content: JSON.stringify({blocks}),
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    jest.mocked(resolveJournalPhoto).mockResolvedValue('file:///resolved.png');
    const open = () =>
      render(
        <SermonNotesScreen
          navigation={{}}
          route={{
            params: {
              selectedDate: '2026-11-25T12:00:00',
              reflectionId: 'note',
              initialStage: 2,
            },
          }}
        />,
      );
    const sample = {
      uri: 'file:///picker/replacement.png',
      name: 'replacement.png',
      type: 'image/png',
    };
    jest
      .mocked(pickImageFromSource)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(sample);
    jest
      .mocked(retainJournalPhoto)
      .mockResolvedValue('journal-photo://replacement.png');
    const view = open();
    const chooseReplacement = async () => {
      fireEvent.press(view.getByText('Choose replacement photo'));
      const picker = view
        .UNSAFE_getAllByType(JournalPhotoSourcePicker)
        .find(item => item.props.visible);
      if (!picker) {
        throw new Error('Replacement photo picker did not open');
      }
      const modal = picker.findByType(Modal);
      fireEvent.press(
        within(picker).getByLabelText('Choose from photo library'),
      );
      await waitFor(() => expect(picker.props.visible).toBe(false));
      if (platform === 'ios') {
        await act(async () => {
          await modal.props.onDismiss();
        });
      }
    };
    await view.findByDisplayValue('Original caption');
    fireEvent(
      view
        .UNSAFE_getAllByType(Image)
        .find(image => image.props.source?.uri === 'file:///missing.png')!,
      'error',
    );
    await chooseReplacement();
    await waitFor(() => expect(pickImageFromSource).toHaveBeenCalledTimes(1));
    expect(retainJournalPhoto).not.toHaveBeenCalled();
    expect(view.getByDisplayValue('Original caption')).toBeTruthy();
    await chooseReplacement();
    await waitFor(() =>
      expect(retainJournalPhoto).toHaveBeenCalledWith(sample.uri),
    );
    view.unmount();
    const expected = [
      blocks[0],
      {...blocks[1], uri: 'journal-photo://replacement.png'},
      blocks[2],
    ];
    await waitFor(async () => {
      expect(
        (await loadSessionNotesDraft('2026-11-25', 'sermon', 'note'))?.blocks,
      ).toEqual(expected);
    });
    jest.mocked(resolveJournalPhoto).mockClear();
    const reopened = open();
    await reopened.findByDisplayValue('Original caption');
    await waitFor(() =>
      expect(resolveJournalPhoto).toHaveBeenCalledWith(
        'journal-photo://replacement.png',
      ),
    );
    expect(reopened.getByDisplayValue('First note')).toBeTruthy();
    expect(reopened.getByDisplayValue('Last note')).toBeTruthy();
  },
);

describe('two Session Notes of the same type and date', () => {
  const selectedDate = '2026-11-25';
  const saved = {
    id: 'saved-note',
    title: 'Saved session',
    type: 'sermon' as const,
    selected_date: selectedDate,
    content: JSON.stringify({
      blocks: [{kind: 'text', id: 'saved-text', text: 'Saved words'}],
    }),
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    metadata: {is_complete: false},
  };
  const unfinished: SessionNotesDraftInput = {
    selectedDate,
    sessionNoteType: 'sermon',
    reflectionId: null,
    title: 'Another session',
    mainScripture: '',
    mainScriptureInput: '',
    series: '',
    part: '',
    speaker: '',
    church: '',
    notice: '',
    carry: '',
    prayer: '',
    prayerAnswer: '',
    showDetails: false,
    stage: 2,
    reflectionStep: 0,
    blocks: [
      {
        kind: 'photo',
        id: 'unsaved-photo',
        text: 'Separate photo caption',
        uri: 'file:///synthetic.png',
      },
    ],
  };
  const open = (reflectionId?: string) =>
    render(
      <SermonNotesScreen
        navigation={{popTo: jest.fn()}}
        route={{
          params: {
            selectedDate: selectedDate + 'T12:00:00',
            reflectionId,
            initialStage: 2,
          },
        }}
      />,
    );

  beforeEach(async () => {
    const values = new Map<string, string>();
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async key => values.get(key) ?? null);
    jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
      values.set(key, value);
    });
    jest.mocked(AsyncStorage.removeItem).mockImplementation(async key => {
      values.delete(key);
    });
    jest.mocked(getLocalReflection).mockResolvedValue(saved);
    jest.mocked(getLocalReflections).mockResolvedValue([saved]);
    jest.mocked(updateLocalReflection).mockResolvedValue(saved);
    jest
      .mocked(createLocalReflection)
      .mockResolvedValue({...saved, id: 'second-note'});
    await saveSessionNotesDraft(unfinished);
  });

  it('resumes Meeting from the regular type picker and keeps edits made under Sermon', async () => {
    jest.mocked(getLocalReflections).mockResolvedValue([]);
    await saveSessionNotesDraft({...unfinished, stage: 1, blocks: []});
    await saveSessionNotesDraft({...unfinished, sessionNoteType: 'meeting', title: 'Planning meeting',
      blocks: [{id: 'idea', kind: 'text', text: 'Meet on Friday'}]});
    const view = open();
    fireEvent.changeText(await view.findByDisplayValue('Another session'), 'Keep this sermon');
    fireEvent.press(view.getByLabelText('Meeting notes'));
    const body = await view.findByDisplayValue('Meet on Friday');
    fireEvent.changeText(body, 'Meet on Saturday');
    view.unmount();
    await waitFor(async () => {
      expect((await loadSessionNotesDraft(selectedDate, 'meeting'))?.blocks[0].text).toBe('Meet on Saturday');
      expect((await loadSessionNotesDraft(selectedDate, 'sermon'))?.title).toBe('Keep this sermon');
    });
  });

  it('opens and saves the requested record while preserving the other photo draft', async () => {
    const view = open(saved.id);
    await view.findByDisplayValue('Saved words');
    expect(view.queryByDisplayValue('Separate photo caption')).toBeNull();
    fireEvent.press(view.getByLabelText('Finished taking notes'));
    await waitFor(() =>
      expect(updateLocalReflection).toHaveBeenCalledWith(
        expect.objectContaining({
          id: saved.id,
          content: expect.stringContaining('Saved words'),
        }),
      ),
    );
    await waitFor(() => expect(AsyncStorage.removeItem).toHaveBeenCalled());
    expect(
      (await loadSessionNotesDraft(selectedDate, 'sermon'))?.blocks,
    ).toEqual(unfinished.blocks);
  });

  it('shows the saved replacement when the same reader regains focus', async () => {
    const withPhoto = (uri: string) => ({
      ...saved,
      content: JSON.stringify({
        blocks: [{id: 'photo', kind: 'photo', text: 'Original caption', uri}],
      }),
    });
    jest
      .mocked(getLocalReflection)
      .mockResolvedValueOnce(withPhoto('journal-photo://missing.png'))
      .mockResolvedValueOnce(withPhoto('journal-photo://replacement.png'));
    jest
      .mocked(resolveJournalPhoto)
      .mockRejectedValueOnce(new Error('Missing photo'))
      .mockResolvedValue('file:///resolved.png');
    const view = render(<SermonNotesDetailScreen />);
    const focus = jest.mocked(useFocusEffect).mock.calls[0][0];
    let blur: ReturnType<typeof focus> = undefined;
    await act(async () => {
      blur = focus();
    });
    expect(await view.findByText('Photo unavailable')).toBeTruthy();
    await act(async () => {
      if (typeof blur === 'function') {
        blur();
      }
      focus();
    });
    expect(await view.findByLabelText('Expand journal photo')).toBeTruthy();
    expect(view.getByText('Original caption')).toBeTruthy();
    expect(resolveJournalPhoto).toHaveBeenLastCalledWith(
      'journal-photo://replacement.png',
    );
    expect(view.queryByText('Photo unavailable')).toBeNull();
  });

  it('deletes the selected record and keeps the separate unfinished photo draft', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      const view = open(saved.id);
      await view.findByDisplayValue('Saved words');
      fireEvent.press(view.getByLabelText(/^Delete /));
      const confirm = alert.mock.lastCall?.[2]?.find(
        button => button.text === 'Delete',
      );
      expect(confirm?.onPress).toBeDefined();
      await act(async () => {
        await confirm!.onPress!();
      });
      expect(deleteLocalReflection).toHaveBeenCalledWith(
        saved.id,
        'sermon',
        selectedDate,
      );
      expect(
        (await loadSessionNotesDraft(selectedDate, 'sermon'))?.blocks,
      ).toEqual(unfinished.blocks);
    } finally {
      alert.mockRestore();
    }
  });

  it('resumes the newer unsaved draft from the date and saves it as its own record', async () => {
    const view = open();
    await view.findByDisplayValue('Separate photo caption');
    fireEvent.press(view.getByLabelText('Finished taking notes'));
    await waitFor(() =>
      expect(createLocalReflection).toHaveBeenCalledWith(
        expect.objectContaining({
          title: unfinished.title,
          content: expect.stringContaining('Separate photo caption'),
        }),
      ),
    );
    expect(updateLocalReflection).not.toHaveBeenCalled();
    await waitFor(async () =>
      expect(await loadSessionNotesDraft(selectedDate, 'sermon')).toBeNull(),
    );
  });
});
