import {getPrayerDraftKey, type PrayerDraft} from '../storage/prayerDraftStorage';
import type {LocalPrayerEntry} from '../storage/prayerStorage';
import {toApiFormat} from './api/prayerApi';
import {fromLocalDateString, toLocalDateString} from '../utils/date';
import {isLocalEntry, isEditedOfflineEntry, sortedRecordJson, type ReviewGroup, type ReviewItem} from './compareJournalBackupEntries';
import type {JournalBackupRestorePlan} from './journalBackupRestorePlan';

const titles = {acts: 'CAST prayer', open: 'Open prayer', 'pray-for-someone': 'Prayer for someone',
  'prayer-request': 'Prayer request', 'prayer-editor': 'Prayer response'};
const hasText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

function reasonToHold(draft: PrayerDraft, requests: ReadonlyMap<string, LocalPrayerEntry>) {
  const {key, type, selectedDate, updatedAt, data} = draft;
  if (!Object.prototype.hasOwnProperty.call(titles, type) || typeof selectedDate !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate) || toLocalDateString(fromLocalDateString(selectedDate)) !== selectedDate ||
      typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) {
    return 'The prayer draft details could not be verified.';
  }
  if (type === 'prayer-editor') {
    const snapshot = data?.prayerRequest;
    const request = requests.get(snapshot?.id);
    if (!request || !hasText(request.id) || request.id === 'default' || !hasText(request.content) ||
        (request.person_name != null && typeof request.person_name !== 'string') || request.selected_date !== selectedDate ||
        key !== getPrayerDraftKey(type, selectedDate, request.id)) {
      return 'This response needs its original local prayer request.';
    }
    // Resume passes the entire embedded request into the editor, including its metadata.
    const embedded = sortedRecordJson(snapshot);
    // Opening the editor directly from the request list saves only these route fields.
    const routeRequest = {id: request.id, selected_date: request.selected_date,
      content: request.content, person_name: request.person_name ?? '', user_id: snapshot.user_id};
    const matchesRoute = [undefined, '', 'local'].includes(snapshot.user_id) &&
      embedded === sortedRecordJson(routeRequest);
    if (!matchesRoute && embedded !== sortedRecordJson(toApiFormat(request)) && embedded !== sortedRecordJson(request)) {
      return 'The original prayer request differs from the copy in this draft.';
    }
    return hasText(data.modalPrayerRequest) ? undefined : 'This response has no writing to reopen.';
  }
  if (key !== getPrayerDraftKey(type, selectedDate)) {
    return 'This draft needs its original prayer or activity.';
  }
  if (data && typeof data === 'object' && !Array.isArray(data) &&
      (data.currentStep === undefined || [0, 1, 2, 3].includes(data.currentStep)) &&
      [data.trackAnswered, data.openPrayerTrackAnswered, data.supplicationTrackAnswered].every(v => v === undefined || typeof v === 'boolean')) {
    if (type === 'open' && hasText(data.openPrayerText)) {return;}
    if (type === 'acts' && data.prayerTexts && typeof data.prayerTexts === 'object' &&
        !Array.isArray(data.prayerTexts) && Object.values(data.prayerTexts).every(v => typeof v === 'string') &&
        ['confession', 'adoration', 'supplication', 'thanksgiving'].some(step => hasText(data.prayerTexts[step]))) {return;}
    if (type === 'pray-for-someone' || type === 'prayer-request') {
      const parts = [data.personName, data.prayerNeed, data.prayerText];
      if (parts.every(v => v === undefined || typeof v === 'string') && parts.some(hasText)) {return;}
    }
  }
  return 'This prayer draft uses writing or progress the editor cannot reopen.';
}

function summary(draft: PrayerDraft) {
  const data = draft.data;
  let writing: unknown[];
  switch (draft.type) {
    case 'acts': writing = ['confession', 'adoration', 'supplication', 'thanksgiving'].map(step => data?.prayerTexts?.[step]); break;
    case 'open': writing = [data?.openPrayerText]; break;
    case 'prayer-editor': writing = [data?.modalPrayerRequest]; break;
    default: writing = [data?.prayerText, data?.prayerNeed, data?.personName];
  }
  const line = writing.find(hasText)?.trim() ?? '';
  return {kind: 'Prayer draft', date: typeof draft.selectedDate === 'string' ? draft.selectedDate : '',
    title: Object.prototype.hasOwnProperty.call(titles, draft.type) ? titles[draft.type] : 'Prayer draft',
    excerpt: line.length > 100 ? line.slice(0, 99) + '…' : line, deleted: false, photos: 0};
}

// Each prayer editor has one standalone draft slot per type and calendar day.
function standaloneCopy(draft: PrayerDraft, requests: ReadonlyMap<string, LocalPrayerEntry>): PrayerDraft | undefined {
  const {type, selectedDate, data, updatedAt} = draft;
  if (!['open', 'acts', 'prayer-request', 'pray-for-someone'].includes(type) || !data) {return;}
  const key = getPrayerDraftKey(type, selectedDate);
  const prefix = `prayer_draft:${type}:${selectedDate}:`;
  if (draft.key === key || !draft.key.startsWith(prefix) || !/^[^:\s]+$/.test(draft.key.slice(prefix.length))) {return;}
  const fields = type === 'acts' ? ['prayerTexts', 'supplicationTrackAnswered'] :
    type === 'open' ? ['openPrayerText', 'openPrayerTrackAnswered'] :
    ['personName', 'prayerNeed', 'prayerText', 'trackAnswered'];
  const writing = Object.fromEntries(['currentStep', ...fields]
    .filter(field => data[field] !== undefined).map(field => [field, data[field]]));
  const copy = {key, type, selectedDate, updatedAt, data: writing};
  return reasonToHold(copy, requests) ? undefined : copy;
}

export function reviewPrayerDraftAdditions(plan: JournalBackupRestorePlan, device: PrayerDraft[],
  groups: Record<ReviewGroup, ReviewItem[]>, prayers: LocalPrayerEntry[], readyIds: ReadonlySet<string>, includeActivityCopies: boolean) {
  const requests = new Map(prayers.filter(prayer => readyIds.has(prayer.id) && prayer.prayer_type === 'people' &&
    prayer.is_prayer_request === true && (isLocalEntry(prayer) || isEditedOfflineEntry(prayer)))
    .map(prayer => [prayer.id, prayer]));
  const byKey = new Map(device.map(draft => [draft.key, draft]));
  const occupied = new Set(byKey.keys());
  const copies = new Map<string, PrayerDraft>();
  const slotCounts = new Map<string, number>();
  const records = plan.operations.filter(op => op.section === 'prayerDrafts')
    .map(op => ({op, draft: JSON.parse(op.value) as PrayerDraft}));
  for (const {op, draft} of records) {
    occupied.add(op.key);
    const copy = standaloneCopy(draft, requests);
    if (copy) {
      copies.set(op.key, copy);
      slotCounts.set(copy.key, (slotCounts.get(copy.key) ?? 0) + 1);
    }
  }
  let availableCopies = 0;
  const additions = [];
  for (const {op, draft} of records) {
    const current = byKey.get(op.key);
    const item: ReviewItem = {id: op.key, backup: summary(draft), device: current ? [summary(current)] : [], reason: ''};
    if (current) {
      byKey.delete(op.key);
      if (sortedRecordJson(current) === sortedRecordJson(draft)) {groups.matching.push(item);}
      else {
        item.reason = 'This prayer draft has different writing or progress on this device.';
        groups.review.push(item);
      }
    } else {
      const copy = copies.get(op.key);
      if (copy) {
        if (occupied.has(copy.key)) {
          item.reason = 'A standalone draft for this prayer type and day already exists on this device or in the backup.';
        } else if (slotCounts.get(copy.key) !== 1) {
          item.reason = 'Several activity drafts would use the same standalone draft. Their writing stays in the backup.';
        } else {
          availableCopies++;
          item.reason = includeActivityCopies ? 'Will add the writing as a standalone prayer draft.' :
            'You can recover this writing as a standalone prayer draft.';
          if (includeActivityCopies) {additions.push({...op, key: copy.key, value: JSON.stringify(copy)});}
        }
        groups.backupOnly.push(item);
        continue;
      }
      const held = reasonToHold(draft, requests);
      item.reason = held ?? 'Ready to continue in the prayer editor.';
      groups.backupOnly.push(item);
      if (!held) {additions.push(op);}
    }
  }
  byKey.forEach(draft => {
    groups.deviceOnly.push({id: draft.key, device: [summary(draft)], reason: ''});
  });
  return {additions, availableCopies};
}
