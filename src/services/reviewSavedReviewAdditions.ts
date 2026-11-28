import type {LocalReviewEntry, ReviewMemorableItem, ReviewType} from '../storage/reviewStorage';
import {isEditedOfflineEntry, isLocalEntry, sortedRecordJson, type ReviewGroup, type ReviewItem} from './compareJournalBackupEntries';
import type {JournalBackupInventory} from './journalBackupInventory';
import type {JournalBackupRestoreOperation, JournalBackupRestorePlan} from './journalBackupRestorePlan';
import {safeJsonParse} from '../utils/safeJsonParse';
import {getRememberedCanonicalIds} from './reviewMemoryService';

const labels: Record<ReviewType, string> = {
  weekly: 'Weekly Review', monthly: 'Monthly Review', quarterly: 'Quarterly Review',
  year_end: 'Year End Review', begin_year: 'Begin Year Review',
};
const kinds = new Set(['sermon', 'prayer', 'reflection', 'scripture', 'journal', 'gratitude', 'win', 'morning', 'evening']);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const optionalText = (value: unknown) => value === undefined || typeof value === 'string';
const periodKey = (r: LocalReviewEntry) => JSON.stringify([r.type, r.periodStart, r.periodEnd]);

function summary(r: LocalReviewEntry) {
  return {kind: Object.prototype.hasOwnProperty.call(labels, r.type) ? labels[r.type] : 'Review',
    date: r.periodStart + ' – ' + r.periodEnd, title: r.status === 'completed' ? 'Completed' : 'Draft',
    excerpt: '', deleted: false, photos: 0};
}

function reviewLinks(inventory: JournalBackupInventory, ready: ReadonlySet<string>) {
  const sources = new Map<string, {section: 'journalRecords' | 'reflectionRecords' | 'prayerRecords'; day: string}>();
  for (const section of ['journalRecords', 'reflectionRecords', 'prayerRecords'] as const) {
    for (const entry of inventory[section]) {
      if (ready.has(entry.id) && (isLocalEntry(entry) || isEditedOfflineEntry(entry))) {
        sources.set(entry.id, {section, day: entry.selected_date});
      }
    }
  }
  const prayerReady = (id: string) => sources.get(id)?.section === 'prayerRecords';
  function bookmarkReady(item: ReviewMemorableItem) {
    if (!item || !kinds.has(item.kind) || !nonempty(item.id) || !nonempty(item.selectedDate) ||
        (item.canonicalIds !== undefined && (!Array.isArray(item.canonicalIds) || !item.canonicalIds.every(nonempty)))) {return false;}
    const ids = getRememberedCanonicalIds(item);
    if (item.kind === 'prayer' && item.id.startsWith('prayer-review:')) {
      // Event IDs identify a moment in a prayer's history. The prayer itself has a different ID.
      const [, event, prayerId, detailId] = item.id.split(':');
      return prayerReady(prayerId) && (event !== 'request_prayed_for' || prayerReady(detailId)) &&
        ids.filter(id => id !== item.id).every(prayerReady);
    }
    return ids.every(id => {
      const source = sources.get(id);
      if (!source) {return false;}
      if (item.kind === 'prayer') {return source.section === 'prayerRecords';}
      if (source.day !== item.selectedDate || source.section === 'prayerRecords') {return false;}
      if (['sermon', 'scripture', 'reflection'].includes(item.kind)) {return source.section === 'reflectionRecords';}
      if (['gratitude', 'win'].includes(item.kind)) {return source.section === 'journalRecords';}
      return true;
    });
  }
  return (r: LocalReviewEntry) => Array.isArray(r.memorableItems) && r.memorableItems.every(bookmarkReady) &&
    (r.prayerSnapshot === undefined || (Array.isArray(r.prayerSnapshot) && r.prayerSnapshot.every(item =>
      item && prayerReady(item.prayerId) && (item.requestId === undefined || prayerReady(item.requestId)) &&
      [item.id, item.eventType, item.eventDate].every(nonempty) && typeof item.title === 'string' &&
      typeof item.subtitle === 'string' && [item.needId, item.text, item.prayerTypeLabel].every(optionalText))));
}

export function reviewSavedReviewAdditions(plan: JournalBackupRestorePlan, inventory: JournalBackupInventory,
  device: JournalBackupInventory, before: ReadonlyMap<string, string>, groups: Record<ReviewGroup, ReviewItem[]>, readyIds: ReadonlySet<string>) {
  if (!inventory.reviews.length && !device.reviews.length) {return [];}
  const indexed = new Map<ReviewType, Set<string>>();
  for (const type of Object.keys(labels) as ReviewType[]) {
    const ids = safeJsonParse<unknown>(before.get('review_local_index:' + type) ?? '[]', {fallback: null});
    if (Array.isArray(ids) && ids.every(nonempty)) {indexed.set(type, new Set(ids));}
  }
  const byId = new Map<string, LocalReviewEntry>();
  const byPeriod = new Map<string, LocalReviewEntry[]>();
  for (const review of device.reviews) {
    byId.set(review.id, review);
    const key = periodKey(review);
    const samePeriod = byPeriod.get(key) ?? [];
    samePeriod.push(review);
    byPeriod.set(key, samePeriod);
  }
  const totals = new Map<string, number>();
  for (const review of inventory.reviews) {
    const key = periodKey(review);
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  const covered = new Set<LocalReviewEntry>();
  const additions: JournalBackupRestoreOperation[] = [];
  const linksReady = reviewLinks(inventory, readyIds);
  for (const op of plan.operations) {
    if (op.section !== 'reviews') {continue;}
    const raw = JSON.parse(op.value);
    const review: LocalReviewEntry = raw;
    const key = periodKey(review);
    const sameId = byId.get(review.id);
    const existing = new Set(byPeriod.get(key));
    if (sameId) {existing.add(sameId);}
    const item: ReviewItem = {id: review.id, backup: summary(review), device: Array.from(existing, summary), reason: ''};
    if (existing.size) {
      existing.forEach(r => covered.add(r));
      if (existing.size === 1 && sameId && indexed.get(sameId.type)?.has(sameId.id) && sortedRecordJson(sameId) === sortedRecordJson(review)) {
        groups.matching.push(item);
      } else {
        item.reason = 'This Review shares a period or ID with a device record that could not be matched.';
        groups.review.push(item);
      }
      continue;
    }
    if (totals.get(key)! > 1) {
      item.reason = 'Multiple Reviews in the backup cover this period.';
    } else if (!isLocalEntry(raw) || !Object.prototype.hasOwnProperty.call(labels, review.type) || !nonempty(review.id) ||
        review.periodStart > review.periodEnd || !['completed', 'draft'].includes(review.status) ||
        !nonempty(review.createdAt) || !nonempty(review.updatedAt) || !optionalText(review.lastStageKey) ||
        !optionalText(review.completedAt) || !review.answers || typeof review.answers !== 'object' ||
        Array.isArray(review.answers) || !Object.values(review.answers).every(value => typeof value === 'string')) {
      item.reason = 'The saved Review details could not be verified.';
    } else if (!indexed.has(review.type)) {
      item.reason = 'The device index for this Review type could not be verified.';
    } else if (!linksReady(review)) {
      item.reason = 'A bookmarked entry or prayer is missing, differs, or needs verification.';
    } else {
      item.reason = 'Ready to restore this Review.';
      additions.push(op);
    }
    groups.backupOnly.push(item);
  }
  for (const review of device.reviews) {
    if (!covered.has(review)) {groups.deviceOnly.push({id: review.id, reason: '', device: [summary(review)]});}
  }
  return additions;
}
