import {fromLocalDateString, toLocalDateString} from '../utils/date';
import type {JournalBackupInventory} from './journalBackupInventory';

const string = (value: unknown): value is string => typeof value === 'string';
const strings = (value: unknown) => Array.isArray(value) && value.every(string);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const optionalString = (value: unknown) => value === undefined || string(value);

const steps = {
  underneath: {routine: 'morning', title: 'Underneath it', source: 'morning_check_in', valid: string},
  carry: {routine: 'morning', title: 'Carry it', source: 'morning_psalm', valid: (v: unknown) =>
    object(v) && strings(v.selectedAttributes) && string(v.customAttribute) && typeof v.showCustomInput === 'boolean'},
  todays_focus: {routine: 'morning', title: 'Today’s focus', source: 'todays_focus', valid: (v: unknown) =>
    object(v) && optionalString(v.selectedCategoryId) && string(v.customFocus) && string(v.personalText) && strings(v.priorities)},
  todos: {routine: 'morning', title: 'To-dos', source: 'todo', valid: (v: unknown) =>
    Array.isArray(v) && v.length > 0 && v.every(item => object(item) && string(item.text) && item.id === undefined)},
  gratitude: {routine: 'evening', title: 'Gratitude', source: 'gratitude', valid: strings},
  win: {routine: 'evening', title: 'Today’s win', source: 'today_win', valid: (v: unknown) =>
    object(v) && optionalString(v.selectedWinTypeId) && string(v.quietWin) && string(v.customWin) && typeof v.isOtherStateActive === 'boolean'},
  looking_forward: {routine: 'evening', title: 'Looking forward', source: 'looking_forward', valid: (v: unknown) =>
    object(v) && optionalString(v.selectedEmotionId) && string(v.customEmotion) && string(v.lookingAheadText)},
  wisdom: {routine: 'evening', title: 'Wisdom', source: 'evening_proverbs', valid: (v: unknown) =>
    object(v) && strings(v.selectedIds) && object(v.applications) && Object.values(v.applications).every(string) &&
    typeof v.showCustom === 'boolean' && string(v.customWisdom) && string(v.text)},
};

function findStep(name: string) {
  return Object.prototype.hasOwnProperty.call(steps, name) ? steps[name as keyof typeof steps] : undefined;
}

export function routineDraftSummary(key: string) {
  const [, routine, date, step] = key.split(':');
  return {kind: routine === 'morning' ? 'Morning routine draft' : routine === 'evening' ? 'Evening routine draft' : 'Routine draft',
    date: date || '', title: findStep(step)?.title ?? 'Unknown step', excerpt: '', photos: 0, deleted: false};
}

export function checkRoutineDrafts(backup: JournalBackupInventory, device: JournalBackupInventory) {
  const savedEntries = new Set<string>();
  const completed = new Set<string>();
  for (const inventory of [backup, device]) {
    for (const entry of inventory.journalRecords) {
      if (entry.content_type === 'gratitude' && entry.metadata?.subtask_id) {continue;}
      savedEntries.add(entry.selected_date + ':' + entry.content_type);
    }
    for (const entry of inventory.reflectionRecords) {
      if (entry.type === 'scripture') {
        for (const source of [entry.source, entry.metadata?.source]) {
          if (source) {savedEntries.add(entry.selected_date + ':' + source);}
        }
      }
    }
    for (const state of inventory.routineStates) {
      const prefix = state.routine + ':' + state.selected_date;
      if (state.completed || !Array.isArray(state.completed_steps)) {completed.add(prefix);}
      else {for (const step of state.completed_steps) {completed.add(prefix + ':' + step);}}
    }
  }

  return (key: string, value: unknown) => {
    const [, routine, day, name] = key.split(':');
    const step = findStep(name);
    if (!step || step.routine !== routine || key !== ['routine_draft', routine, day, name].join(':') ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day) || toLocalDateString(fromLocalDateString(day)) !== day) {
      return 'The routine, day or step could not be verified.';
    }
    if (completed.has(routine + ':' + day) || completed.has(routine + ':' + day + ':' + name) ||
        savedEntries.has(day + ':' + step.source)) {
      return 'This routine or step already has a saved result.';
    }
    if (name === 'todos' && Array.isArray(value) && value.some(item => object(item) && item.id !== undefined)) {
      return 'These to-dos refer to previously saved entries.';
    }
    if (!step.valid(value)) {return 'The routine editor could not verify this draft.';}
  };
}
