import type {ContentRef, RoutineState} from '../storage/routineStateStorage';
import {isEditedOfflineEntry, isLocalEntry, sortedRecordJson, type ReviewGroup, type ReviewItem} from './compareJournalBackupEntries';
import type {JournalBackupRestoreOperation, JournalBackupRestorePlan} from './journalBackupRestorePlan';

function summary(state: RoutineState) {
  const count = Array.isArray(state.completed_steps) ? state.completed_steps.length : 0;
  return {
    kind: state.routine === 'morning' ? 'Morning routine' : 'Evening routine',
    date: state.selected_date,
    title: state.completed ? 'Completed' : 'In progress',
    excerpt: count + (count === 1 ? ' step completed' : ' steps completed'),
    photos: 0,
    deleted: false,
  };
}

export function reviewRoutineAdditions(plan: JournalBackupRestorePlan, before: ReadonlyMap<string, string>,
  groups: Record<ReviewGroup, ReviewItem[]>, readyIds: ReadonlySet<string>) {
  const device = new Map<string, RoutineState>();
  const deviceKeyById = new Map<string, string>();
  for (const [key, value] of Array.from(before)) {
    if (!key.startsWith('routine_state:')) {continue;}
    const state: RoutineState = JSON.parse(value);
    device.set(key, state);
    deviceKeyById.set(state.id, key);
  }

  const routines = plan.operations.filter(op => op.section === 'routineStates');
  const targets = new Map<string, {domain: ContentRef['domain']; type: string}>();
  if (routines.length) {
    for (const op of plan.operations) {
      if (!['journalRecords', 'reflectionRecords', 'prayerRecords'].includes(op.section)) {continue;}
      const entry = JSON.parse(op.value);
      if (!readyIds.has(entry.id) || !(isLocalEntry(entry) || isEditedOfflineEntry(entry))) {continue;}
      if (op.section === 'journalRecords') {targets.set(entry.id, {domain: 'journal', type: entry.content_type});}
      if (op.section === 'reflectionRecords') {targets.set(entry.id, {domain: 'reflection', type: entry.type});}
      if (op.section === 'prayerRecords') {targets.set(entry.id, {domain: 'prayer', type: 'prayer'});}
    }
  }

  function linkReady(ref: ContentRef) {
    const target = targets.get(ref?.local_id);
    return !!target && target.domain === ref.domain && (ref.content_type === undefined || target.type === ref.content_type);
  }

  const reviewed = new Set<string>();
  const additions: JournalBackupRestoreOperation[] = [];
  for (const op of routines) {
    const raw = JSON.parse(op.value);
    const state: RoutineState = raw;
    const item: ReviewItem = {id: state.id, backup: summary(state), device: [], reason: ''};
    const priorKey = deviceKeyById.get(state.id);
    for (const key of priorKey && priorKey !== op.key ? [op.key, priorKey] : [op.key]) {
      if (!device.has(key)) {continue;}
      reviewed.add(key);
      item.device.push(summary(device.get(key)!));
    }
    if (item.device.length) {
      if (item.device.length === 1 && priorKey === op.key && sortedRecordJson(device.get(op.key)) === sortedRecordJson(state)) {
        groups.matching.push(item);
      } else {
        item.reason = 'This device already has different routine progress for this date or routine ID.';
        groups.review.push(item);
      }
      continue;
    }

    const refs = state.content_refs;
    if (!isLocalEntry(raw) || !state.id || !['morning', 'evening'].includes(state.routine) ||
        typeof state.completed !== 'boolean' || !Array.isArray(state.completed_steps) ||
        !state.completed_steps.every(step => typeof step === 'string' && step.trim().length > 0) ||
        [state.started_at, state.completed_at].some(value => value !== undefined && typeof value !== 'string') ||
        (refs !== undefined && (!refs || typeof refs !== 'object' || Array.isArray(refs)))) {
      item.reason = 'Held because the saved routine progress could not be verified.';
    } else if (!Object.values(refs ?? {}).every(value => Array.isArray(value) ? value.every(linkReady) : linkReady(value))) {
      item.reason = 'Held because a linked entry is missing, differs, or needs verification.';
    } else {
      additions.push(op);
      item.reason = 'Ready to restore routine progress.';
    }
    groups.backupOnly.push(item);
  }
  for (const [key, state] of Array.from(device)) {
    if (!reviewed.has(key)) {groups.deviceOnly.push({id: state.id, device: [summary(state)], reason: ''});}
  }
  return additions;
}
