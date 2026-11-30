import {isManagedJournalPhoto, resolveJournalPhoto, restoreJournalPhotos} from '../storage/journalManagedPhoto';
import {v4 as uuid, v5 as stableId} from 'uuid';
import {JOURNAL_BACKUP_APP_IDENTIFIER, journalBackupFromInventory, type JournalBackupEnvelopeV1} from '../services/journalBackupContract';
import {
  countJournalBackupRecords, JOURNAL_BACKUP_ARCHIVE_FORMAT, JOURNAL_BACKUP_ARCHIVE_LIMITS as limits,
  preflightJournalBackupArchiveRestore, validateJournalBackupArchiveManifest, type JournalBackupArchiveAssetV1, type JournalBackupArchiveManifestV1,
} from '../services/journalBackupArchiveContract';

import {buildJournalBackupInventory} from '../services/journalBackupInventory';
import {captureJournalForAdditions, addReviewedJournalEntries} from '../services/journalBackupRestoreExecutor';
import {createJournalRestoreStorage} from '../storage/journalRestoreStorage';
import {localJournalMutations} from '../storage/journalMutationCoordinator';
import {reviewSavedReviewAdditions} from '../services/reviewSavedReviewAdditions';
import {reviewWritingDraftAdditions} from '../services/reviewWritingDraftAdditions';
import {reviewPrayerDraftAdditions} from '../services/reviewPrayerDraftAdditions';
import {reviewRoutineAdditions} from '../services/reviewRoutineAdditions';
import {reviewBibleStudyAdditions} from '../services/reviewBibleStudyAdditions';
import {isEditedOfflineEntry, isLocalEntry, type EntryOwnership, reviewJournalBackupEntries} from '../services/compareJournalBackupEntries';
import {planJournalBackupRestore} from '../services/journalBackupRestorePlan';
import {backupBlockCollections, journalBackupPhotoResolver, validateArchivePhotoBlocks} from '../services/journalBackupPhotoBlocks';

export class BackupPhotoExportError extends Error {
  constructor(section: string, date: string, photoNumber: number, reason: string) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? ` on ${date}` : '';
    super(`${section}${day}, photo ${photoNumber}. ${reason}`);
  }
}

type Fingerprint = (uri: string, remaining: number) => Promise<string>;

function photoIdentity(asset: JournalBackupArchiveAssetV1) {
  return [asset.mediaType, asset.byteLength, asset.sha256].join(':');
}

// Prepares the canonical journal, reflection and prayer photo blocks in a local
// snapshot. Device paths for these blocks stay outside the serializable manifest.
export async function prepareJournalPhotoExport(backup: JournalBackupEnvelopeV1, describe: Fingerprint,
  localPhotoCopies?: Map<string, string>) {
  const byUri = new Map<string, JournalBackupArchiveAssetV1>();
  let assetBytes = 0;
  const sourceFiles = new Map<string, string>();

  async function project<T extends EntryOwnership & {id: string; selected_date: string; metadata?: Record<string, unknown>}>(records: T[], section: string) {
    const projected: T[] = [];
    for (const entry of records) {
      let result = entry;
      let photoNumber = 0;
      for (const group of backupBlockCollections(entry)) {
        if (!group.blocks.some(block => block.kind === 'photo' && block.uri != null && block.uri !== '')) {continue;}
        const journalBlocks = [];
        for (const block of group.blocks) {
          if (block.kind === 'photo') {photoNumber++;}
          if (block.kind !== 'photo' || block.uri == null || block.uri === '') {
            journalBlocks.push(block);
            continue;
          }
          const uri = block.uri;
          const photoError = (reason: string) => new BackupPhotoExportError(section, entry.selected_date, photoNumber, reason);
          if (typeof uri === 'string' && /^https?:\/\//i.test(uri)) {
            throw photoError('This photo links to the web. Replace it with a copy saved on your device and try again.');
          }
          if (typeof uri !== 'string' || uri.length > 4096 || (!uri.startsWith('file:///') && !isManagedJournalPhoto(uri)) || /[\r\n\t]/.test(uri)) {
            throw photoError('This photo location is unsupported. Replace the attachment with a local JPEG or PNG and try again.');
          }
          let asset = byUri.get(uri);
          if (!asset) {
            if (byUri.size >= limits.maxAssetCount) {throw photoError('The backup exceeds the photo count limit.');}
            const remaining = limits.maxTotalAssetBytes - assetBytes;
            let description: string;
            try {
              const file = await resolveJournalPhoto(uri);
              description = await describe(file, remaining);
              sourceFiles.set(uri, file);
            } catch {
              throw photoError('Journal could not read this photo. Check that it opens on this device and try again.');
            }
            if (description === '-1') {throw photoError('The photo file is missing. Reattach a saved copy and try again.');}
            if (description === '-2') {throw photoError('This photo format or location is unsupported. Replace the attachment with a local JPEG or PNG and try again.');}
            if (description === '-4') {throw photoError('Adding this photo exceeds the backup size limit.');}
            const result = /^(\d{1,10}):([a-f0-9]{64})$/.exec(description);
            const byteLength = Number(result?.[1]);
            if (!result || byteLength <= 0 || byteLength > Math.min(remaining, limits.maxAssetBytes)) {
              throw photoError('Journal could not verify this photo. Check that it opens on this device and try again.');
            }
            const assetId = uuid();
            const mediaType = uri.endsWith('.png') ? 'image/png' : 'image/jpeg';
            asset = {
              assetId,
              path: 'objects/' + assetId,
              ownerRecordId: entry.id,
              kind: 'image',
              byteLength,
              sha256: result[2],
              mediaType,
            };
            byUri.set(uri, asset);
            assetBytes += byteLength;
          }
          if (localPhotoCopies && isManagedJournalPhoto(uri) && (isLocalEntry(entry) || isEditedOfflineEntry(entry))) {
            localPhotoCopies.set(photoIdentity(asset), uri);
          }
          journalBlocks.push({...block, uri: asset.path});
        }
        result = group.replace(result, journalBlocks);
      }
      projected.push(result);
    }
    return projected;
  }
  const inventory = backup.inventory;
  const projected = {
    ...inventory,
    journalRecords: await project(inventory.journalRecords, 'Journal entry'),
    reflectionRecords: await project(inventory.reflectionRecords, 'Reflection'),
    prayerRecords: await project(inventory.prayerRecords, 'Prayer'),
  };
  const manifest: JournalBackupArchiveManifestV1 = {
    format: JOURNAL_BACKUP_ARCHIVE_FORMAT,
    archiveVersion: 1,
    appIdentifier: JOURNAL_BACKUP_APP_IDENTIFIER,
    snapshotId: uuid(),
    createdAt: backup.exportedAt,
    backup: {...backup, inventory: projected},
    assets: Array.from(byUri.values()),
    totals: {records: countJournalBackupRecords(backup), assets: byUri.size, assetBytes},
  };
  if (!validateJournalBackupArchiveManifest(manifest).valid) {throw new Error('Invalid archive manifest');}
  const sources = Array.from(byUri, ([uri, asset]) => {
    return [asset.byteLength, asset.sha256, sourceFiles.get(uri)].join('\t');
  }).join('\n');
  return {manifest, sources};
}

export async function prepareJournalPhotoManifest(backup: JournalBackupEnvelopeV1, describe: Fingerprint) {
  return (await prepareJournalPhotoExport(backup, describe)).manifest;
}

// The platform returns one line of measured evidence followed by the exact decrypted JSON.
function verifiedSnapshot(result: string) {
  const end = result.indexOf('\n');
  if (end <= 0) {throw new Error('Missing stream evidence');}
  const evidence = JSON.parse(result.slice(0, end));
  const candidate = JSON.parse(result.slice(end + 1));
  if (!Array.isArray(evidence?.photos) || !Array.isArray(candidate?.assets) ||
      evidence.photos.length !== candidate.assets.length || evidence.photos.length > limits.maxAssetCount) {
    throw new Error('Photo count mismatch');
  }
  const assetByteLengths: Record<string, number> = Object.create(null);
  candidate.assets.forEach((asset: JournalBackupArchiveAssetV1, index: number) => {
    const photo = evidence.photos[index];
    if (!asset || !Array.isArray(photo) || photo.length !== 2 ||
        photo[0] !== asset.byteLength || photo[1] !== asset.sha256) {throw new Error('Invalid photo evidence');}
    assetByteLengths[asset.assetId] = photo[0];
  });
  const checked = preflightJournalBackupArchiveRestore(candidate, {
    containerByteLength: evidence.containerByteLength, manifestByteLength: evidence.manifestByteLength,
    authenticatedFinalMarkerVerified: true, assetByteLengths,
  });
  if (!checked.valid || !checked.manifest) {throw new Error('Invalid snapshot');}
  return {manifest: checked.manifest, containerBytes: evidence.containerByteLength as number};
}

function appendMissingIndexes(plan: ReturnType<typeof planJournalBackupRestore>, before: ReadonlyMap<string, string>,
  added: ReadonlySet<string>, forReviews: boolean) {
  return plan.operations.flatMap(op => {
    if (op.kind !== 'index' || op.key.startsWith('review_local_index:') !== forReviews) {return [];}
    const ids = (JSON.parse(op.value) as string[]).filter(id => added.has(id));
    if (!ids.length) {return [];}
    const existing: unknown = JSON.parse(before.get(op.key) ?? '[]');
    if (!Array.isArray(existing) || existing.some(id => typeof id !== 'string')) {throw new Error('Invalid device index');}
    const included = new Set(existing);
    return [{...op, value: JSON.stringify([...existing, ...ids.filter(id => !included.has(id))])}];
  });
}

// Both destinations append to existing indexes in their original order. The caller
// selects only absent records after applying the destination's media rules.
export function planMissingLocalEntries(plan: ReturnType<typeof planJournalBackupRestore>,
  before: ReadonlyMap<string, string>, include: (id: string) => boolean) {
  if (!plan.valid) {throw new Error('Invalid entry restore plan');}
  const sections = new Set(['journalRecords', 'prayerRecords', 'reflectionRecords']);
  const added = new Set<string>();
  const records = plan.operations.filter(op => {
    if (op.kind !== 'record' || !sections.has(op.section) || before.has(op.key)) {return false;}
    const entry = JSON.parse(op.value);
    if (!isLocalEntry(entry)) {return false;}
    if (!include(entry.id)) {return false;}
    added.add(entry.id);
    return true;
  });
  const indexes = appendMissingIndexes(plan, before, added, false);
  return {...plan, operations: [...records, ...indexes], operationCounts: {record: records.length, index: indexes.length}};
}

export function mediaRestoreToken(document: string): string | undefined {
  const end = document.indexOf('\n');
  if (end <= 0) {return undefined;}
  const token = JSON.parse(document.slice(0, end)).mediaRestoreToken;
  return typeof token === 'string' && /^[0-9a-f]{32}$/.test(token) ? token : undefined;
}

function archivedPhotoLeaf(asset: JournalBackupArchiveAssetV1, id = asset.assetId) {
  if (asset.byteLength > 16 * 1024 * 1024) {return undefined;}
  if (asset.mediaType === 'image/png') {return id + '.png';}
  if (asset.mediaType === 'image/jpeg') {return id + '.jpg';}
  return undefined;
}

// Build a local destination only after authenticating and validating the original.
function recoveredSessionNoteCopy(original: JournalBackupArchiveManifestV1) {
  const source = original.backup.inventory.reflectionRecords[0];
  verifySavedSessionNote(original, original.snapshotId);
  const id = stableId(source.id, original.snapshotId);
  const copy = {...source, id, title: (source.title || 'Session Note') + ' (recovered copy)', version: 1, sync_status: 'local'};
  const key = `reflection_local:sermon:${source.selected_date}:${id}`;
  const inventory = buildJournalBackupInventory([[key, JSON.stringify(copy)]]);
  return {...original, backup: journalBackupFromInventory(inventory, original.backup.exportedAt),
    assets: original.assets.map(asset => ({...asset, ownerRecordId: id}))};
}

export async function compareLocalSnapshotResult(document: string, describe: Fingerprint, includeActivityCopies = false,
  scope: 'journal' | 'saved-session-note' | 'saved-session-note-copy' = 'journal') {
  const original = verifiedSnapshot(document).manifest;
  const copy = scope === 'saved-session-note-copy';
  const saved = copy ? recoveredSessionNoteCopy(original) : original;
  const photoLeaf = (asset: JournalBackupArchiveAssetV1) => archivedPhotoLeaf(asset,
    copy ? stableId(asset.assetId, saved.snapshotId) : asset.assetId);
  const token = mediaRestoreToken(document);
  const storage = createJournalRestoreStorage('');
  const before = await captureJournalForAdditions(storage, localJournalMutations);
  const device = journalBackupFromInventory(buildJournalBackupInventory(Array.from(before)));
  let comparisonDevice = device;
  if (scope !== 'journal') {
    const [target] = saved.backup.inventory.recordLocations.reflectionRecords;
    if (saved.totals.records !== 1 || !target || saved.backup.inventory.reflectionRecords[0]?.type !== 'sermon') {
      throw new Error('Expected one saved Session Note.');
    }
    // A moved record or another occupant can conflict. Other entries' photos
    // are irrelevant to this import. Keep the complete before-map for commit.
    const keys = new Set([target.key]);
    for (const locations of Object.values(device.inventory.recordLocations)) {
      for (const location of locations) {
        if (location.id === target.id) {keys.add(location.key);}
      }
    }
    comparisonDevice = journalBackupFromInventory(buildJournalBackupInventory(
      Array.from(before).filter(([key]) => keys.has(key))));
  }
  const localPhotoCopies = new Map<string, string>();
  const {manifest: current} = await prepareJournalPhotoExport(comparisonDevice, describe, localPhotoCopies);
  const groups = reviewJournalBackupEntries(saved, current);
  const missing = new Map(groups.backupOnly.map(item => [item.id, item]));
  const assets = new Map(saved.assets.map(asset => [asset.path, asset]));
  const checksByEntry = new Map<string, Map<string, JournalBackupArchiveAssetV1>>();
  const inventory = saved.backup.inventory;
  function localize<T extends {id: string} & EntryOwnership>(record: T) {
    if (!missing.has(record.id)) {return record;}
    const localRecord = isEditedOfflineEntry(record) ? {...record, sync_status: 'local'} : record;
    if (!isLocalEntry(localRecord)) {return record;}
    const checks = new Map<string, JournalBackupArchiveAssetV1>();
    let result = localRecord;
    for (const group of backupBlockCollections(record)) {
      if (!group.blocks.some(block => block.kind === 'photo' && block.uri)) {continue;}
      const blocks = [];
      for (const block of group.blocks) {
        if (block.kind !== 'photo' || !block.uri) {blocks.push(block); continue;}
        // reviewJournalBackupEntries has verified each path against the archive inventory.
        const asset = assets.get(block.uri)!;
        const leaf = token && photoLeaf(asset);
        const uri = localPhotoCopies.get(photoIdentity(asset)) ?? (leaf && ('journal-photo://' + leaf));
        if (!uri) {return localRecord;}
        checks.set(uri, asset);
        blocks.push({...block, uri});
      }
      result = group.replace(result, blocks);
    }
    checksByEntry.set(record.id, checks);
    return result;
  }
  const plan = planJournalBackupRestore({...saved.backup, inventory: {...inventory,
    journalRecords: inventory.journalRecords.map(localize),
    reflectionRecords: inventory.reflectionRecords.map(localize),
    prayerRecords: inventory.prayerRecords.map(localize),
  }});
  const photosToVerify = new Map<string, JournalBackupArchiveAssetV1>();
  const imports = new Map<string, string>();
  missing.forEach(item => {item.reason = 'Held for account verification.';});
  const additions = planMissingLocalEntries(plan, before, id => {
    const item = missing.get(id);
    if (!item) {return false;}
    const checks = checksByEntry.get(id);
    if (!checks) {item.reason = 'Held for photo restore.'; return false;}
    let needsImport = false;
    checks.forEach((asset, uri) => {
      if (localPhotoCopies.has(photoIdentity(asset))) {photosToVerify.set(uri, asset);}
      else {
        imports.set(asset.assetId, photoLeaf(asset)!);
        needsImport = true;
      }
    });
    item.reason = needsImport ? 'Ready to add with photos from this backup.' : checks.size ? 'Ready to add with photos already saved in this journal.' : 'Ready to add to this device.';
    return true;
  });
  const readyIds = new Set(groups.matching.map(item => item.id));
  for (const op of additions.operations) {
    if (op.kind === 'record') {readyIds.add(JSON.parse(op.value).id);}
  }
  const studies = reviewBibleStudyAdditions(plan, before, groups, readyIds);
  const routines = reviewRoutineAdditions(plan, before, groups, readyIds);
  const reviews = reviewSavedReviewAdditions(plan, inventory, device.inventory, before, groups, readyIds);
  const prayerDrafts = reviewPrayerDraftAdditions(plan, device.inventory.prayerDrafts, groups, inventory.prayerRecords, readyIds, includeActivityCopies);
  const drafts = [
    ...prayerDrafts.additions,
    ...reviewWritingDraftAdditions(plan, inventory, device.inventory, groups, readyIds),
  ];
  const reviewIds = new Set<string>(reviews.map(op => JSON.parse(op.value).id));
  const reviewIndexes = appendMissingIndexes(plan, before, reviewIds, true);
  additions.operations.push(...studies, ...routines, ...reviews, ...reviewIndexes, ...drafts);
  additions.operationCounts.index += reviewIndexes.length;
  additions.operationCounts.record += studies.length + routines.length + reviews.length + drafts.length;
  const count = additions.operationCounts.record;
  let available = count > 0;
  return {groups, count, availableActivityCopies: prayerDrafts.availableCopies, includeActivityCopies, held: groups.backupOnly.length - count, importsPhotos: imports.size > 0, async confirm(checkOwner?: () => Promise<unknown>) {
    if (!available) {throw new Error('Compare this backup again.');}
    available = false;
    try {
      for (const [uri, asset] of Array.from(photosToVerify)) {
        const file = await resolveJournalPhoto(uri);
        if (await describe(file, asset.byteLength) !== asset.byteLength + ':' + asset.sha256) {
          throw new Error('The local photo changed after comparison.');
        }
      }
      if (imports.size && token) {
        const sources = saved.assets.map(asset => [asset.byteLength, asset.sha256, imports.get(asset.assetId) ?? '-'].join('\t'));
        await checkOwner?.();
        await restoreJournalPhotos(token, sources.join('\n'));
      }
      return await addReviewedJournalEntries(storage, localJournalMutations, additions, before, uuid(), checkOwner);
    } finally {
      before.clear();
    }
  }};
}

export function planStagedLocalSnapshot(result: string, staged: readonly {file: string; byteLength: number; sha256: string}[]) {
  const {backup, assets} = verifiedSnapshot(result).manifest;
  if (assets.length !== staged.length) {throw new Error('Staged photo count mismatch');}
  const files = assets.map((asset, index) => {
    const photo = staged[index];
    if (photo.byteLength !== asset.byteLength || photo.sha256 !== asset.sha256) {
      throw new Error('Staged photo content mismatch');
    }
    return {assetId: asset.assetId, file: photo.file};
  });
  const {inventory} = backup;
  const resolve = journalBackupPhotoResolver([...inventory.journalRecords, ...inventory.reflectionRecords,
    ...inventory.prayerRecords], assets, files);
  const plan = planJournalBackupRestore({...backup, inventory: {...inventory,
    journalRecords: inventory.journalRecords.map(resolve),
    reflectionRecords: inventory.reflectionRecords.map(resolve),
    prayerRecords: inventory.prayerRecords.map(resolve),
  }});
  if (!plan.valid) {throw new Error('Invalid restore mapping');}
  return plan;
}

export function inspectSavedSessionNoteDocument(document: string, snapshotId: string) {
  return verifySavedSessionNote(verifiedSnapshot(document).manifest, snapshotId);
}

function restorableSessionNote(manifest: JournalBackupArchiveManifestV1) {
  const notes = manifest.backup.inventory.reflectionRecords;
  const note = notes[0];
  if (manifest.totals.records === 1 && notes.length === 1 && note?.type === 'sermon' &&
      !note.deleted && (isLocalEntry(note) || isEditedOfflineEntry(note))) return note;
}

function verifySavedSessionNote(manifest: JournalBackupArchiveManifestV1, snapshotId: string) {
  const note = restorableSessionNote(manifest);
  if (manifest.snapshotId !== snapshotId || !note) {
    throw new Error('This backup does not contain the selected Session Note.');
  }
  if (!planJournalBackupRestore(manifest.backup).valid) throw new Error('Invalid restore mapping');
  validateArchivePhotoBlocks([note], manifest.assets);
  return {title: note.title || 'Session Note', date: note.selected_date, photos: manifest.assets.length};
}

export function inspectLocalSnapshotResult(result: string, expectedSnapshotId?: string) {
  const {manifest, containerBytes} = verifiedSnapshot(result);
  const {backup, assets, totals, createdAt, snapshotId} = manifest;
  const note = restorableSessionNote(manifest);
  if (expectedSnapshotId !== undefined && snapshotId !== expectedSnapshotId) throw new Error('Unexpected backup version');
  const plan = planJournalBackupRestore(backup);
  if (!plan.valid) {throw new Error('Invalid restore mapping');}
  const inventory = backup.inventory;
  validateArchivePhotoBlocks([...inventory.journalRecords, ...inventory.reflectionRecords, ...inventory.prayerRecords], assets);
  const entrySections: Record<string, number> = {
    'Journal records': inventory.journalRecords.length,
    'Reflections': inventory.reflectionRecords.length,
    'Prayers': inventory.prayerRecords.length,
    'Bible studies': inventory.bibleStudySessions.length,
    'Routine drafts': inventory.authoredDrafts.routines.length,
    'Routine progress': inventory.routineStates.length,
    'Prayer drafts': inventory.prayerDrafts.length,
    'Session Note drafts': inventory.authoredDrafts.sessionNotes.length,
    'Guided reflection drafts': inventory.authoredDrafts.guidedReflections.length,
    'Reviews': inventory.reviews.length,
  };
  const fileOnlySections: Record<string, number> = {
    'Gospel records': inventory.gospelAuthoredContent.length,
    'Settings': inventory.preferences.length + (inventory.reviewSettings === null ? 0 : 1),
    'Older records': inventory.legacyAuthoredContent.journalRecords.length + inventory.legacyAuthoredContent.reflectionLogs.length,
  };
  return {
    createdAt, containerBytes, records: totals.records, photos: totals.assets, photoBytes: totals.assetBytes,
    sessionNote: note ? {title: note.title || 'Session Note', date: note.selected_date} : undefined,
    entrySections: Object.entries(entrySections).filter(([, count]) => count > 0),
    fileOnlySections: Object.entries(fileOnlySections).filter(([, count]) => count > 0),
  };
}
