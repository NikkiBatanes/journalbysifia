import type {LocalJournalEntry} from '../storage/journalStorage';
import type {JournalBackupArchiveAssetV1} from './journalBackupArchiveContract';

type PhotoRecord = {id: string; type?: string; content?: unknown; metadata?: Record<string, unknown>};
type BackupBlock = {kind: string; uri?: string; [field: string]: unknown};

// Session Notes store editor blocks in serialized content. Other entries use
// metadata.journalBlocks. Older records may carry both.
export function backupBlockCollections<T extends PhotoRecord>(entry: T) {
  type Collection = {blocks: BackupBlock[]; replace: (record: T, blocks: BackupBlock[]) => T};
  const collections: Collection[] = [];
  const add = (value: unknown, replace: Collection['replace']) => {
    if (value === undefined) {return;}
    if (!Array.isArray(value) || value.some(block => !block || typeof block.kind !== 'string')) {
      throw new Error('Invalid journal blocks');
    }
    collections.push({blocks: value, replace});
  };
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
      if (!group.blocks.some(block => block.kind === 'photo' && block.uri)) {continue;}
      result = group.replace(result, group.blocks.map(block => block.kind === 'photo' && block.uri
        ? {...block, uri: 'objects/' + byPath.get(block.uri)}
        : block));
    }
    return result;
  };
}

export function validateArchivePhotoBlocks(records: readonly PhotoRecord[], assets: readonly JournalBackupArchiveAssetV1[]) {
  const byPath = new Map<string, JournalBackupArchiveAssetV1>();
  for (const asset of assets) {
    if (asset.kind !== 'image' || byPath.has(asset.path) || asset.path !== 'objects/' + asset.assetId) {
      throw new Error('Invalid archive photo inventory');
    }
    byPath.set(asset.path, asset);
  }
  const ownedPaths = new Set<string>();
  for (const entry of records) {
    for (const block of backupBlockCollections(entry).flatMap(group => group.blocks)) {
      if (block.kind !== 'photo' || block.uri == null || block.uri === '') {continue;}
      const photo = byPath.get(block.uri);
      if (!photo) {throw new Error('Unrecognized archive photo reference');}
      if (entry.id === photo.ownerRecordId) {ownedPaths.add(block.uri);}
    }
  }
  if (ownedPaths.size !== byPath.size) {throw new Error('Photo missing from its owning entry');}
}
