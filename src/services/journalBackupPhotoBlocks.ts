import type {JournalBackupInventory, KeyedBackupRecord} from './journalBackupInventory';
import type {LocalJournalEntry} from '../storage/journalStorage';
import type {JournalBackupArchiveAssetV1} from './journalBackupArchiveContract';

type PhotoRecord = {id: string; type?: string; content?: unknown; metadata?: Record<string, unknown>; draft?: KeyedBackupRecord};
type BackupBlock = {kind: string; uri?: string; [field: string]: unknown};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function draftMediaRecords(inventory: JournalBackupInventory) {
  return [...inventory.authoredDrafts.sessionNotes, ...inventory.authoredDrafts.guidedReflections].map(draft => ({
    id: draft.key, selected_date: draft.key.split(':')[1], draft,
  }));
}

export function replaceMediaDrafts(inventory: JournalBackupInventory, records: ReturnType<typeof draftMediaRecords>) {
  const drafts = new Map(records.map(row => [row.id, row.draft]));
  const replace = (draft: KeyedBackupRecord) => drafts.get(draft.key) ?? draft;
  return {...inventory.authoredDrafts, sessionNotes: inventory.authoredDrafts.sessionNotes.map(replace),
    guidedReflections: inventory.authoredDrafts.guidedReflections.map(replace)};
}

export function inventoryMediaRecords(inventory: JournalBackupInventory): PhotoRecord[] {
  return [...inventory.journalRecords, ...inventory.reflectionRecords, ...inventory.prayerRecords, ...draftMediaRecords(inventory)];
}

export const isAttachment = (block: BackupBlock) => block.kind === 'photo' || block.kind === 'voice';
export const isArchivedAttachment = (block: BackupBlock) =>
  isAttachment(block) && typeof block.uri === 'string' && block.uri.startsWith('objects/');

// Session Notes store editor blocks in serialized content. Other entries use
// metadata.journalBlocks. Older records may carry both.
export function backupBlockCollections<T extends PhotoRecord>(entry: T) {
  type Collection = {legacyUnpacked: boolean; blocks: BackupBlock[]; replace: (record: T, blocks: BackupBlock[]) => T};
  const collections: Collection[] = [];
  const add = (value: unknown, replace: Collection['replace'], legacyUnpacked = false) => {
    if (value === undefined) {return;}
    if (!Array.isArray(value) || value.some(block => !block || typeof block.kind !== 'string')) {
      throw new Error('Invalid journal blocks');
    }
    collections.push({blocks: value, replace, legacyUnpacked});
  };
  function addAnswers(read: (record: T) => unknown, write: (record: T, value: object) => T) {
    const value = read(entry);
    if (!object(value) || !Array.isArray(value.answers)) return;
    value.answers.forEach((answer, index) => {
      if (!object(answer)) return;
      add(answer.notes, (record, notes) => {
        const current = read(record) as {answers: unknown[]};
        const answers = current.answers.map((row, i) => i === index ? {...answer, notes} : row);
        return write(record, {...current, answers});
      }, true);
    });
  }

  const draft = entry.draft;
  if (draft && object(draft.value)) {
    const value = draft.value;
    if (draft.key.startsWith('session_notes_draft_v1:')) {
      add(value.blocks, (record, blocks) => ({...record, draft: {...draft, value: {...value, blocks}}}), true);
    } else {
      addAnswers(record => record.draft?.value, (record, payload) => ({...record, draft: {...draft, value: payload}}));
    }
  }
  if (entry.type === 'guided') {
    addAnswers(record => record.metadata?.guidedJourney, (record, guidedJourney) => ({
      ...record, metadata: {...record.metadata, guidedJourney},
    }));
    if (typeof entry.content === 'string' && entry.content.trimStart().startsWith('{')) {
      const read = (record: T): unknown => {
        try {return JSON.parse(record.content as string);} catch {return undefined;}
      };
      addAnswers(read, (record, value) => ({...record, content: JSON.stringify(value)}));
    }
  }
  add(entry.metadata?.journalBlocks, (record, journalBlocks) => ({
    ...record, metadata: {...record.metadata, journalBlocks},
  }));
  if (entry.type === 'sermon' && typeof entry.content === 'string' && entry.content.trimStart().startsWith('{')) {
    let content: Record<string, unknown>;
    try {content = JSON.parse(entry.content);} catch {return collections;}
    add(content.blocks, (record, blocks) => ({...record, content: JSON.stringify({...content, blocks})}));
  }
  return collections;
}

type StagedPhoto = {assetId: string; file: string};

export function isStagedPhotoName(value: unknown): value is string {
  return typeof value === 'string' && value.length === 38 && /^photo-[a-f0-9]{32}$/.test(value);
}

// Both inventories must come from the same authenticated import. Native staging
// verifies the bytes. Here we bind archive paths to local names before planning writes.
export function resolveJournalBackupPhotoBlocks(
  records: readonly LocalJournalEntry[],
  assets: readonly JournalBackupArchiveAssetV1[],
  stagedPhotos: readonly StagedPhoto[],
): LocalJournalEntry[] {
  return records.map(journalBackupPhotoResolver(records, assets, stagedPhotos));
}

export function journalBackupPhotoResolver(
  records: readonly PhotoRecord[],
  assets: readonly JournalBackupArchiveAssetV1[],
  stagedPhotos: readonly StagedPhoto[],
) {
  const stagedFiles = new Map<string, string>();
  const filenames = new Set<string>();
  for (const {assetId, file} of stagedPhotos) {
    if (!isStagedPhotoName(file) || stagedFiles.has(assetId) || filenames.has(file)) {
      throw new Error('Invalid or duplicate staged photo');
    }
    stagedFiles.set(assetId, file);
    filenames.add(file);
  }

  if (assets.length !== stagedFiles.size || assets.some(asset => !stagedFiles.has(asset.assetId))) {
    throw new Error('Photo inventory does not match staged files');
  }
  validateArchivePhotoBlocks(records, assets);
  const byPath = new Map(assets.map(asset => [asset.path, stagedFiles.get(asset.assetId)!]));
  return <T extends PhotoRecord>(entry: T): T => {
    let result = entry;
    for (const group of backupBlockCollections(entry)) {
      if (!group.blocks.some(isArchivedAttachment)) {continue;}
      result = group.replace(result, group.blocks.map(block => isArchivedAttachment(block) && block.uri
        ? {...block, uri: 'objects/' + byPath.get(block.uri)}
        : block));
    }
    return result;
  };
}

export function validateArchivePhotoBlocks(records: readonly PhotoRecord[], assets: readonly JournalBackupArchiveAssetV1[]) {
  const byPath = new Map<string, JournalBackupArchiveAssetV1>();
  for (const asset of assets) {
    if ((asset.kind !== 'image' && !(asset.kind === 'audio' && asset.mediaType === 'audio/mp4')) || byPath.has(asset.path) || asset.path !== 'objects/' + asset.assetId) {
      throw new Error('Invalid archive photo inventory');
    }
    byPath.set(asset.path, asset);
  }
  const ownedPaths = new Set<string>();
  for (const entry of records) {
    for (const group of backupBlockCollections(entry)) {
      for (const block of group.blocks) {
        if (!isAttachment(block) || !block.uri) continue;
        // Earlier formats omitted bytes for recordings, drafts and nested guided answers.
        if (!isArchivedAttachment(block) && (group.legacyUnpacked || block.kind === 'voice')) continue;
        const asset = byPath.get(block.uri);
        if (!asset || asset.kind !== (block.kind === 'voice' ? 'audio' : 'image')) throw new Error('Unrecognized archive attachment reference');
        if (entry.id === asset.ownerRecordId) ownedPaths.add(block.uri);
      }
    }
  }
  if (ownedPaths.size !== byPath.size) {throw new Error('Photo missing from its owning entry');}
}
