import type {BibleStudySession} from '../storage/bibleStudyStorage';
import type {JournalBackupInventory} from './journalBackupInventory';
import type {JournalBackupRestoreOperation, JournalBackupRestorePlan} from './journalBackupRestorePlan';
import {isEditedOfflineEntry, isLocalEntry, sortedRecordJson, type ReviewGroup, type ReviewItem} from './compareJournalBackupEntries';

const steps = new Set(['passage', 'read', 'observe', 'understand', 'respond']);
const stages = new Set(['home', 'read', 'observe', 'understand', 'respond', 'saved', 'detail']);

function summary(study: BibleStudySession) {
  return {kind: 'Bible study', date: study.selected_date, excerpt: '', photos: 0, deleted: false,
    title: typeof study.passage?.reference === 'string' ? study.passage.reference.slice(0, 100) : ''};
}

export function reviewBibleStudyAdditions(plan: JournalBackupRestorePlan, before: ReadonlyMap<string, string>,
  groups: Record<ReviewGroup, ReviewItem[]>, ready: ReadonlySet<string>) {
  const studyOps = plan.operations.filter(op => op.section === 'bibleStudySessions');
  const localStudies = Array.from(before).filter(([key]) => key.startsWith('bible_study_session:'));
  if (!studyOps.length && !localStudies.length) {return [];}
  // Only use links whose exact record was compared, or will be written in this transaction.
  const linked = new Map<string, (JournalBackupInventory['reflectionRecords'] | JournalBackupInventory['prayerRecords'])[number]>();
  for (const op of plan.operations) {
    if (op.section === 'reflectionRecords' || op.section === 'prayerRecords') {
      const entry = JSON.parse(op.value);
      if (ready.has(entry.id) && (isLocalEntry(entry) || isEditedOfflineEntry(entry))) {
        linked.set(op.key, entry);
      }
    }
  }
  function linkReady(study: BibleStudySession, domain: 'reflection' | 'prayer') {
    const ref = domain === 'reflection' ? study.reflection_ref : study.prayer_ref;
    if (ref == null) {return domain === 'prayer';}
    const type = domain === 'reflection' ? 'scripture' : 'prayer';
    if (typeof ref.local_id !== 'string' || !ref.local_id || (ref.domain != null && ref.domain !== domain) ||
        (ref.content_type != null && ref.content_type !== type)) {return false;}
    const prefix = domain === 'reflection' ? 'reflection_local:scripture:' : 'prayer_local:';
    const record = linked.get(prefix + study.selected_date + ':' + ref.local_id);
    if (!record || record.id !== ref.local_id || record.selected_date !== study.selected_date) {return false;}
    const {metadata} = record;
    if (metadata?.bibleStudySessionId != null && metadata.bibleStudySessionId !== study.id) {return false;}
    if (domain === 'prayer' && metadata?.bibleStudyReflectionId != null) {
      return metadata.bibleStudyReflectionId === study.reflection_ref?.local_id;
    }
    return metadata?.bibleStudySessionId === study.id;
  }

  const incoming = new Set<string>();
  const sessions: JournalBackupRestoreOperation[] = [];
  for (const op of studyOps) {
    incoming.add(op.key);
    const raw = JSON.parse(op.value);
    const study: BibleStudySession = raw;
    const item: ReviewItem = {id: study.id, backup: summary(study), device: [], reason: ''};
    const prior = before.get(op.key);
    if (prior !== undefined) {
      const existing = JSON.parse(prior);
      item.device.push(summary(existing));
      if (sortedRecordJson(existing) === sortedRecordJson(study)) {groups.matching.push(item);}
      else {
        item.reason = 'The study on this device has different saved details.';
        groups.review.push(item);
      }
      continue;
    }
    if (!isLocalEntry(raw) || !study.passage?.reference || typeof study.passage.reference !== 'string' ||
        !stages.has(study.current_stage) || !steps.has(study.current_step) ||
        !Array.isArray(study.completed_steps) || !study.completed_steps.every(step => steps.has(step)) ||
        typeof study.completed !== 'boolean' || typeof study.started_at !== 'string' || typeof study.updated_at !== 'string' ||
        !Number.isSafeInteger(study.version) || study.version < 1) {
      item.reason = 'Held because this study’s local details could not be verified.';
    } else if (!linkReady(study, 'reflection') || !linkReady(study, 'prayer')) {
      item.reason = 'Held because a linked reflection or prayer is missing, differs, or needs verification.';
    } else {
      sessions.push(op);
      item.reason = 'Ready to add with its linked entries.';
    }
    groups.backupOnly.push(item);
  }
  for (const [key, value] of localStudies) {
    if (!incoming.has(key)) {
      const study: BibleStudySession = JSON.parse(value);
      groups.deviceOnly.push({id: study.id, device: [summary(study)], reason: ''});
    }
  }
  return sessions;
}
