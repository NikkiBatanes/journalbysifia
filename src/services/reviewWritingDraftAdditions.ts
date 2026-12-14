import {isSessionNotesDraft, sessionNotesDraftKey} from '../storage/sessionNotesDraftStorage';
import {checkRoutineDrafts, routineDraftSummary} from './routineDraftRestore';
import {resolveSessionNoteType} from '../types/sessionNotes';
import {isBlockAllowedInContext, isJournalBlockKind, NOTE_BLOCK_REGISTRY} from '../components/journal/shared/noteBlockRegistry';
import {getGuidedReflectionPath} from '../data/guidedReflectionPaths';
import {guidedReflectionDraftKey} from '../storage/guidedReflectionDraftStorage';
import {GUIDED_REFLECTION_FORMAT} from '../types/guidedReflection';
import {fromLocalDateString, toLocalDateString} from '../utils/date';
import {isEditedOfflineEntry, isLocalEntry, sortedRecordJson, type ReviewGroup, type ReviewItem} from './compareJournalBackupEntries';
import type {JournalBackupInventory, KeyedBackupRecord} from './journalBackupInventory';
import type {JournalBackupRestorePlan} from './journalBackupRestorePlan';

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string';
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(string);
const alignment = (value: unknown) => value === 'left' || value === 'center' || value === 'right';
const noteTextFields = ['secondary', 'note', 'reference', 'scriptureText', 'scriptureReference', 'scriptureVersion',
  'outlineStyle', 'eraPeriod', 'languageKind', 'englishWord', 'meaning', 'origin', 'sectionSource', 'anchorId'];

function validNotes(notes: unknown, context: 'reflection' | 'session'): boolean {
  if (!Array.isArray(notes) || !notes.every(object)) {return false;}
  const ids = new Set<string>();
  const columns = new Set(notes.filter(note => note.kind === 'column' && !note.parentColumnId).map(note => note.id));
  return notes.every(note => {
    if (!string(note.id) || !note.id || ids.has(note.id)) {return false;}
    ids.add(note.id);
    const alignments = note.tableCellAlignments;
    return isJournalBlockKind(note.kind) && isBlockAllowedInContext(note.kind, context) && string(note.text) &&
      noteTextFields.every(field => note[field] === undefined || string(note[field])) &&
      ['points', 'historyTypes', 'languageDetails'].every(field => note[field] === undefined || strings(note[field])) &&
      ['completed', 'tableEditing'].every(field => note[field] === undefined || typeof note[field] === 'boolean') &&
      (note.tableRows === undefined || (Array.isArray(note.tableRows) && note.tableRows.every(strings))) &&
      (alignments === undefined || (Array.isArray(alignments) && (alignments.every(alignment) ||
        alignments.every(row => Array.isArray(row) && row.every(alignment))))) &&
      (note.parentColumnId === undefined ? note.columnSide === undefined :
        columns.has(note.parentColumnId) && NOTE_BLOCK_REGISTRY[note.kind].allowInColumn && (note.columnSide === 'left' || note.columnSide === 'right'));
  });
}

function unsupportedMedia(block: unknown, mediaReady: boolean) {
  if (!object(block)) return false;
  if (block.kind !== 'photo' && block.kind !== 'voice') return !!block.uri;
  const scheme = block.kind === 'voice' ? 'journal-voice://' : 'journal-photo://';
  return !mediaReady || (block.uri != null && block.uri !== '' && !(typeof block.uri === 'string' && block.uri.startsWith(scheme)));
}

function guidedHoldReason(key: string, draft: unknown, mediaReady: boolean) {
  const [, day, pathId] = key.split(':');
  const path = getGuidedReflectionPath(pathId);
  const steps = new Set(path?.steps.map(step => step.id));
  if (!path || !/^\d{4}-\d{2}-\d{2}$/.test(day) || toLocalDateString(fromLocalDateString(day)) !== day ||
      key !== guidedReflectionDraftKey(day, pathId) || !object(draft) || draft.format !== GUIDED_REFLECTION_FORMAT ||
      draft.pathId !== pathId || !string(draft.pathTitle) || draft.completed !== false ||
      !string(draft.currentStepId) || !steps.has(draft.currentStepId) ||
      (draft.entryTitle !== undefined && !string(draft.entryTitle)) ||
      (draft.stoppedAtStepId !== undefined && !(string(draft.stoppedAtStepId) && steps.has(draft.stoppedAtStepId))) ||
      !Array.isArray(draft.answers)) {
    return 'The date, reflection path or saved step could not be verified.';
  }
  const seen = new Set<string>();
  for (const answer of draft.answers) {
    if (!object(answer) || !string(answer.stepId) || !steps.has(answer.stepId) || seen.has(answer.stepId) ||
        !['text', 'optionalText'].every(field => answer[field] === undefined || string(answer[field])) ||
        (answer.selected !== undefined && !strings(answer.selected)) ||
        (answer.fields !== undefined && !(object(answer.fields) && Object.values(answer.fields).every(string))) ||
        !Array.isArray(answer.notes)) {
      return 'The editor could not verify the saved answers.';
    }
    seen.add(answer.stepId);
    if (answer.notes.some(note => unsupportedMedia(note, mediaReady))) {
      return 'This draft contains media that this backup cannot restore.';
    }
    if (!validNotes(answer.notes, 'reflection')) {return 'The editor could not verify the saved note blocks.';}
  }
}

function guidedSummary(key: string, value: unknown) {
  const [, date, pathId] = key.split(':');
  const title = object(value) && string(value.entryTitle) && value.entryTitle.trim() ||
    getGuidedReflectionPath(pathId)?.title || 'Guided reflection draft';
  const step = object(value) && getGuidedReflectionPath(pathId)?.steps.find(item => item.id === value.currentStepId);
  return {kind: 'Guided reflection draft', date: date || '', title, excerpt: step ? step.prompt : '', photos: 0, deleted: false};
}

function reviewDrafts(plan: JournalBackupRestorePlan, section: string, device: KeyedBackupRecord[],
  groups: Record<ReviewGroup, ReviewItem[]>, summary: typeof guidedSummary, holdReason: (key: string, value: unknown) => string | undefined,
  editorName: string) {
  const remaining = new Map(device.map(record => [record.key, record]));
  const additions = [];
  for (const op of plan.operations) {
    if (op.section !== section) {continue;}
    const value: unknown = JSON.parse(op.value);
    const current = remaining.get(op.key);
    const item: ReviewItem = {id: op.key, backup: summary(op.key, value),
      device: current ? [summary(op.key, current.value)] : [], reason: ''};
    if (current) {
      remaining.delete(op.key);
      if (sortedRecordJson(current.value) === sortedRecordJson(value)) {groups.matching.push(item);}
      else {
        item.reason = 'This device has different writing or progress for the same draft.';
        groups.review.push(item);
      }
    } else {
      const held = holdReason(op.key, value);
      item.reason = held ?? `Ready to continue in the ${editorName} editor.`;
      groups.backupOnly.push(item);
      if (!held) {additions.push(op);}
    }
  }
  remaining.forEach(({key, value}) => groups.deviceOnly.push({id: key, device: [summary(key, value)], reason: ''}));
  return additions;
}

function sessionSummary(key: string, value: unknown) {
  const title = object(value) && string(value.title) ? value.title.slice(0, 100) : '';
  return {kind: 'Session Note draft', date: key.split(':')[1] || '', title, excerpt: '', photos: 0, deleted: false};
}

export function reviewWritingDraftAdditions(plan: JournalBackupRestorePlan, backup: JournalBackupInventory,
  device: JournalBackupInventory, groups: Record<ReviewGroup, ReviewItem[]>, readyIds: ReadonlySet<string>,
  readyMediaDrafts: ReadonlySet<string> = new Set()) {
  const sessionParents = new Map(backup.reflectionRecords.filter(entry => entry.type === 'sermon' &&
    readyIds.has(entry.id) && (isLocalEntry(entry) || isEditedOfflineEntry(entry))).map(entry => [entry.id, entry]));
  // The new-note route also resumes the latest incomplete Session Note of the same type and date.
  const latestByType = new Map<string, JournalBackupInventory['reflectionRecords'][number]>();
  for (const entry of [...device.reflectionRecords, ...Array.from(sessionParents.values())]) {
    if (entry.deleted || entry.type !== 'sermon') {continue;}
    const key = sessionNotesDraftKey(entry.selected_date, resolveSessionNoteType(entry));
    const latest = latestByType.get(key);
    if (!latest || latest.created_at < entry.created_at) {latestByType.set(key, entry);}
  }
  const linkedDraftKeys = new Set([...device.authoredDrafts.sessionNotes, ...backup.authoredDrafts.sessionNotes].map(row => row.key));
  function sessionHoldReason(key: string, value: unknown) {
    if (!isSessionNotesDraft(value) || !Number.isInteger(value.stage) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value.selectedDate) ||
        toLocalDateString(fromLocalDateString(value.selectedDate)) !== value.selectedDate ||
        !Number.isFinite(Date.parse(value.updatedAt)) || new Date(value.updatedAt).toISOString() !== value.updatedAt ||
        value.reflectionId === '' || key !== sessionNotesDraftKey(value.selectedDate, value.sessionNoteType, value.reflectionId)) {
      return 'The date, note type or saved step could not be verified.';
    }
    if (value.blocks.some(block => unsupportedMedia(block, readyMediaDrafts.has(key)))) {
      return 'This draft contains media that this backup cannot restore.';
    }
    if (!validNotes(value.blocks, 'session')) {return 'The editor could not verify the saved note blocks.';}
    if (value.reflectionId !== null) {
      const parent = sessionParents.get(value.reflectionId);
      if (!parent || parent.selected_date !== value.selectedDate || !Number.isFinite(Date.parse(parent.updated_at)) ||
          value.updatedAt <= parent.updated_at) {
        return 'The original local Session Note is missing, differs, or already has a newer save.';
      }
      // A malformed saved note would stop the normal editor before it loads its draft.
      if (typeof parent.content === 'string') {
        try {JSON.parse(parent.content);} catch {return 'The editor could not open the original Session Note.';}
      }
    } else {
      const latest = latestByType.get(key);
      if (latest?.metadata?.is_complete === false && (value.updatedAt <= latest.updated_at ||
          linkedDraftKeys.has(sessionNotesDraftKey(value.selectedDate, value.sessionNoteType, latest.id)))) {
        return 'The editor already has an unfinished Session Note for this type and date.';
      }
    }
  }

  return [
    ...reviewDrafts(plan, 'authoredDrafts.routines', device.authoredDrafts.routines,
      groups, routineDraftSummary, checkRoutineDrafts(backup, device), 'routine'),
    ...reviewDrafts(plan, 'authoredDrafts.guidedReflections', device.authoredDrafts.guidedReflections,
      groups, guidedSummary, (key, value) => guidedHoldReason(key, value, readyMediaDrafts.has(key)), 'guided reflection'),
    ...reviewDrafts(plan, 'authoredDrafts.sessionNotes', device.authoredDrafts.sessionNotes,
      groups, sessionSummary, sessionHoldReason, 'Session Note'),
  ];
}
