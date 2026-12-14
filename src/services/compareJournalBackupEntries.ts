import {withOriginalSessionTitle} from '../utils/sessionNoteRestoreTitle';
import type {JournalBackupInventory} from './journalBackupInventory';
import type {JournalBackupArchiveManifestV1} from './journalBackupArchiveContract';
import {backupBlockCollections, inventoryMediaRecords, isArchivedAttachment, validateArchivePhotoBlocks} from './journalBackupPhotoBlocks';
import {planJournalBackupRestore} from './journalBackupRestorePlan';

const sections = ['journalRecords', 'reflectionRecords', 'prayerRecords'] as const;

type Section = typeof sections[number];
type Entry = JournalBackupArchiveManifestV1['backup']['inventory'][Section][number];
type LocatedEntry = {entry: Entry; key: string; section: Section};
type EntrySummary = {kind: string; date: string; title: string; excerpt: string; deleted: boolean; photos: number};
export type ReviewItem = {id: string; reason: string; backup?: EntrySummary; device: EntrySummary[]};
export type ReviewGroup = 'matching' | 'backupOnly' | 'deviceOnly' | 'review' | 'backupOnlyDeletions';

export type EntryOwnership = {deleted?: unknown; server_id?: unknown; linked_account_id?: unknown; user_id?: unknown; sync_status?: unknown};
export function isLocalEntry(entry: EntryOwnership) {
  return !entry.deleted && entry.server_id == null && entry.linked_account_id == null && entry.user_id == null &&
    (entry.sync_status == null || entry.sync_status === 'local');
}

// The offline editors mark every updated entry pending, even before account linking.
export function isEditedOfflineEntry(entry: {sync_status?: unknown; version?: unknown; deleted?: unknown;
  server_id?: unknown; user_id?: unknown; linked_account_id?: unknown}) {
  return entry.sync_status === 'pending' && typeof entry.version === 'number' && Number.isSafeInteger(entry.version) &&
    entry.version >= 2 && !entry.deleted && entry.server_id == null && entry.user_id == null && entry.linked_account_id == null;
}

export function journalBackupIdentityCounts(inventory: JournalBackupInventory) {
  const counts = new Map<string, number>();
  for (const record of [...inventory.journalRecords, ...inventory.prayerRecords, ...inventory.reflectionRecords,
    ...inventory.reviews, ...inventory.routineStates, ...inventory.bibleStudySessions]) {
    const ids = new Set([record.id.toLowerCase()]);
    if ('server_id' in record && typeof record.server_id === 'string') ids.add(record.server_id.toLowerCase());
    ids.forEach(id => counts.set(id, (counts.get(id) ?? 0) + 1));
  }
  return counts;
}

export function sortedRecordJson(record: unknown) {
  return JSON.stringify(record, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {return value;}
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
}

function firstAuthoredLine(value: unknown): string | undefined {
  if (!Array.isArray(value)) {return undefined;}
  for (const item of value) {
    const line = typeof item === 'string' ? item : item?.text;
    if (typeof line === 'string' && line.trim()) {return line;}
  }
  return undefined;
}

function summarize({entry, section}: LocatedEntry): EntrySummary {
  let title = '';
  let excerpt = '';
  if (!entry.deleted) {
    title = 'title' in entry && typeof entry.title === 'string' ? entry.title.trim() : '';
    let body: unknown = entry.content;
    // Structured entries can include internal IDs and URLs. Display only authored text.
    if (typeof body === 'string' && ['[', '{', '"'].includes(body.trimStart()[0])) {
      try {
        const parsed = JSON.parse(body);
        body = typeof parsed === 'string' ? parsed : parsed?.text ?? parsed?.title ??
          firstAuthoredLine(parsed?.blocks) ?? firstAuthoredLine(parsed?.items) ?? firstAuthoredLine(parsed?.answers);
      } catch { body = ''; }
    }
    title = title.length > 100 ? title.slice(0, 99) + '…' : title;
    const label = (typeof body === 'string' && body.trim()) || firstAuthoredLine(entry.metadata?.journalBlocks)?.trim() || '';
    excerpt = label.length > 100 ? label.slice(0, 99) + '…' : label;
  }
  const photos = backupBlockCollections(entry).flatMap(group => group.blocks).filter(block => block.kind === 'photo' && block.uri).length;
  const kind = section === 'reflectionRecords' && 'type' in entry && entry.type === 'sermon' ? 'Session Note' :
    {journalRecords: 'Journal entry', reflectionRecords: 'Reflection', prayerRecords: 'Prayer'}[section];
  return {kind, date: entry.selected_date, title, excerpt, deleted: !!entry.deleted, photos};
}

function indexEntries(manifest: JournalBackupArchiveManifestV1) {
  if (!planJournalBackupRestore(manifest.backup).valid) {
    throw new Error('Invalid entry locations');
  }
  const {inventory} = manifest.backup;
  validateArchivePhotoBlocks(inventoryMediaRecords(inventory), manifest.assets);
  const photos = new Map(manifest.assets.map(photo => [photo.path, photo]));
  const byId = new Map<string, LocatedEntry>();
  const byKey = new Map<string, LocatedEntry>();
  for (const section of sections) {
    const locations = new Map(inventory.recordLocations[section].map(location => [location.id, location.key]));
    const entries = section === 'reflectionRecords' ? inventory.reflectionRecords.map(withOriginalSessionTitle) : inventory[section];
    for (const entry of entries) {
      const key = locations.get(entry.id)!;
      const record = {entry, key, section};
      byId.set(entry.id, record);
      byKey.set(key, record);
    }
  }

  function photoIdentity(uri: string) {
    const photo = photos.get(uri)!;
    return [photo.sha256, photo.byteLength, photo.mediaType];
  }
  function photoList(entry: Entry) {
    return backupBlockCollections(entry).flatMap(group => group.blocks.flatMap(block =>
      isArchivedAttachment(block) && block.uri ? [photoIdentity(block.uri)] : []));
  }
  function normalizedEntry(entry: Entry, includePhotoIdentity: boolean) {
    let normalized = isEditedOfflineEntry(entry) ? {...entry, sync_status: 'local' as const} : entry;
    for (const group of backupBlockCollections(entry)) {
      if (!group.blocks.some(block => isArchivedAttachment(block) && block.uri)) {continue;}
      normalized = group.replace(normalized, group.blocks.map(block =>
        isArchivedAttachment(block) && block.uri ? {...block, uri: includePhotoIdentity ? JSON.stringify(photoIdentity(block.uri)) : ''} : block));
    }
    return normalized;
  }
  function content(entry: Entry) {
    return sortedRecordJson(normalizedEntry(entry, true));
  }
  return {byId, byKey, content, photoList, authoredContent: (entry: Entry) => normalizedEntry(entry, false).content};
}

// An occupied singleton and an entry moved elsewhere may point to two separate device records.
export function reviewJournalBackupEntries(backup: JournalBackupArchiveManifestV1, device: JournalBackupArchiveManifestV1) {
  const incoming = indexEntries(backup);
  const local = indexEntries(device);
  const groups: Record<ReviewGroup, ReviewItem[]> = {matching: [], backupOnly: [], deviceOnly: [], review: [], backupOnlyDeletions: []};
  incoming.byId.forEach((record, id) => {
    const sameId = local.byId.get(id);
    const occupant = local.byKey.get(record.key);
    const counterparts = sameId ? [sameId] : [];
    if (occupant && occupant !== sameId) {counterparts.push(occupant);}
    const item: ReviewItem = {id, backup: summarize(record), device: counterparts.map(summarize), reason: ''};
    if (!counterparts.length) {
      groups[record.entry.deleted ? 'backupOnlyDeletions' : 'backupOnly'].push(item);
    } else if (sameId && sameId === occupant && incoming.content(record.entry) === local.content(sameId.entry)) {
      groups.matching.push(item);
    } else {
      const reasons: string[] = [];
      if (sameId && sameId.key !== record.key) {reasons.push('This entry is saved in a different location on this device.');}
      if (occupant && occupant !== sameId) {reasons.push('Another device entry occupies this spot.');}
      if (sameId) {
        if (!!sameId.entry.deleted !== !!record.entry.deleted) {reasons.push('One version is marked deleted.');}
        if (!record.entry.deleted && !sameId.entry.deleted) {
          if (item.backup?.title !== item.device[0].title) {reasons.push('The title differs.');}
          if (incoming.authoredContent(record.entry) !== local.authoredContent(sameId.entry) || item.backup?.excerpt !== item.device[0].excerpt) {
            reasons.push('The entry content differs.');
          }
        }
        if (JSON.stringify(incoming.photoList(record.entry)) !== JSON.stringify(local.photoList(sameId.entry))) {
          reasons.push('The attached photos differ.');
        }
      }
      item.reason = reasons.join(' ') || 'The saved entry details differ.';
      groups.review.push(item);
    }
  });
  local.byId.forEach((record, id) => {
    if (!incoming.byId.has(id) && !incoming.byKey.has(record.key)) {
      groups.deviceOnly.push({id, device: [summarize(record)], reason: ''});
    }
  });
  return groups;
}

export function compareJournalBackupEntries(backup: JournalBackupArchiveManifestV1, device: JournalBackupArchiveManifestV1) {
  const groups = reviewJournalBackupEntries(backup, device);
  return {
    matching: groups.matching.length, backupOnly: groups.backupOnly.length,
    deviceOnly: groups.deviceOnly.length, review: groups.review.length,
    backupOnlyDeletions: groups.backupOnlyDeletions.length,
  };
}
