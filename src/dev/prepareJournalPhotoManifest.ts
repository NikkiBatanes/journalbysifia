import {restoredSessionNote, withOriginalSessionTitle} from '../utils/sessionNoteRestoreTitle';
import {isManagedJournalPhoto, isManagedJournalRecording, resolveJournalRecording, resolveJournalPhoto, restoreJournalPhotos} from '../storage/journalManagedPhoto';
import {emitMomentsStructuralRefresh} from '../utils/momentsRefresh';
import {reviewLinkedBackupEntries} from '../services/journalLinkedBackupRestore';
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
import {journalBackupIdentityCounts, isEditedOfflineEntry, isLocalEntry, type EntryOwnership, reviewJournalBackupEntries} from '../services/compareJournalBackupEntries';
import {planJournalBackupRestore} from '../services/journalBackupRestorePlan';
import {backupBlockCollections, draftMediaRecords, replaceMediaDrafts, inventoryMediaRecords, isAttachment, isArchivedAttachment, journalBackupPhotoResolver, validateArchivePhotoBlocks} from '../services/journalBackupPhotoBlocks';

export class BackupPhotoExportError extends Error {
  constructor(section: string, date: string, photoNumber: number, reason: string, kind = 'photo') {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? ` on ${date}` : '';
    super(`${section}${day}, ${kind} ${photoNumber}. ${reason}`);
    this.name = 'BackupPhotoExportError';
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
        if (!group.blocks.some(block => isAttachment(block) && block.uri != null && block.uri !== '')) {continue;}
        const journalBlocks = [];
        for (const block of group.blocks) {
          if (isAttachment(block)) {photoNumber++;}
          if (!isAttachment(block) || block.uri == null || block.uri === '') {
            journalBlocks.push(block);
            continue;
          }
          const voice = block.kind === 'voice';
          const uri = block.uri;
          const photoError = (reason: string) => new BackupPhotoExportError(section, entry.selected_date, photoNumber, reason, voice ? 'recording' : 'photo');
          if (voice && (typeof uri !== 'string' || !uri.toLowerCase().endsWith('.m4a'))) {
            throw photoError('Only saved Journal recordings can be included.');
          }
          if (typeof uri === 'string' && /^https?:\/\//i.test(uri)) {
            throw photoError('This photo links to the web. Replace it with a copy saved on your device and try again.');
          }
          if (typeof uri !== 'string' || uri.length > 4096 || (!uri.startsWith('file:///') && !isManagedJournalPhoto(uri) && !isManagedJournalRecording(uri)) || /[\r\n\t]/.test(uri)) {
            throw photoError('This photo location is unsupported. Replace the attachment with a local JPEG or PNG and try again.');
          }
          let asset = byUri.get(uri);
          if (!asset) {
            if (byUri.size >= limits.maxAssetCount) {throw photoError('The backup exceeds the photo count limit.');}
            const remaining = limits.maxTotalAssetBytes - assetBytes;
            let description: string;
            try {
              const file = voice ? await resolveJournalRecording(uri, true) : await resolveJournalPhoto(uri);
              if (!voice && file.toLowerCase().endsWith('.m4a')) throw new Error('Expected a photo');
              description = await describe(file, voice ? Math.min(remaining, 16 * 1024 * 1024) : remaining);
              sourceFiles.set(uri, file);
            } catch {
              if (voice) throw photoError('Journal could not read this recording on this device.');
              throw photoError('Journal could not read this photo. Check that it opens on this device and try again.');
            }
            if (voice && !/^[1-9]/.test(description)) throw photoError('The recording must be readable and at most 16 MiB.');
            if (description === '-1') {throw photoError('The photo file is missing. Reattach a saved copy and try again.');}
            if (description === '-2') {throw photoError('This photo format or location is unsupported. Replace the attachment with a local JPEG or PNG and try again.');}
            if (description === '-4') {throw photoError('Adding this photo exceeds the backup size limit.');}
            const result = /^(\d{1,10}):([a-f0-9]{64})$/.exec(description);
            const byteLength = Number(result?.[1]);
            if (!result || byteLength <= 0 || byteLength > Math.min(remaining, limits.maxAssetBytes)) {
              throw photoError('Journal could not verify this photo. Check that it opens on this device and try again.');
            }
            const assetId = uuid();
            const mediaType = voice ? 'audio/mp4' : uri.endsWith('.png') ? 'image/png' : 'image/jpeg';
            asset = {
              assetId,
              path: 'objects/' + assetId,
              ownerRecordId: entry.id,
              kind: voice ? 'audio' : 'image',
              byteLength,
              sha256: result[2],
              mediaType,
            };
            byUri.set(uri, asset);
            assetBytes += byteLength;
          }
          if (asset.kind !== (voice ? 'audio' : 'image')) throw photoError('The attachment type changed.');
          if (localPhotoCopies && (isManagedJournalPhoto(uri) || isManagedJournalRecording(uri)) && (isLocalEntry(entry) || isEditedOfflineEntry(entry))) {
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
    authoredDrafts: replaceMediaDrafts(inventory, await project(draftMediaRecords(inventory), 'Writing draft')),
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
  before: ReadonlyMap<string, string>, include: (id: string) => boolean,
  verifiedLinkedIds?: ReadonlySet<string>) {
  if (!plan.valid) {throw new Error('Invalid entry restore plan');}
  const sections = new Set(['journalRecords', 'prayerRecords', 'reflectionRecords']);
  const added = new Set<string>();
  const records = plan.operations.filter(op => {
    if (op.kind !== 'record' || !sections.has(op.section) || before.has(op.key)) {return false;}
    const entry = JSON.parse(op.value);
    if (!isLocalEntry(entry) && !verifiedLinkedIds?.has(entry.id)) {return false;}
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
  if (asset.kind === 'audio' && asset.mediaType === 'audio/mp4') return id + '.m4a';
  if (asset.mediaType === 'image/png') {return id + '.png';}
  if (asset.mediaType === 'image/jpeg') {return id + '.jpg';}
  return undefined;
}

type BackupReflection = JournalBackupEnvelopeV1['inventory']['reflectionRecords'][number];

function sessionNoteCopy(source: BackupReflection, snapshotId: string) {
  const id = stableId(source.id, snapshotId);
  const record = restoredSessionNote(source, id);
  return {record, key: `reflection_local:sermon:${source.selected_date}:${id}`};
}

// Build a local destination only after authenticating and validating the original.
function recoveredSessionNoteCopy(original: JournalBackupArchiveManifestV1) {
  verifySavedSessionNote(original, original.snapshotId);
  const {record: copy, key} = sessionNoteCopy(original.backup.inventory.reflectionRecords[0], original.snapshotId);
  const id = copy.id;
  const inventory = buildJournalBackupInventory([[key, JSON.stringify(copy)]]);
  return {...original, backup: journalBackupFromInventory(inventory, original.backup.exportedAt),
    assets: original.assets.map(asset => ({...asset, ownerRecordId: id}))};
}

// Keep the original deletion in place. A pre-deletion snapshot can add a separate
// note through the same reviewed, append-only transaction as other missing items.
function recoverableDeletedNotes(original: JournalBackupArchiveManifestV1, device: JournalBackupEnvelopeV1) {
  const inventory = original.backup.inventory;
  const deleted = new Map(device.inventory.reflectionRecords.filter(row => row.type === 'sermon' && row.deleted === true &&
    row.sync_status === 'pending' && row.server_id == null && row.linked_account_id == null && (row as EntryOwnership).user_id == null).map(row => [row.id, row]));
  const copies = new Map<string, ReturnType<typeof sessionNoteCopy>>();
  const skipKeys = new Set<string>();
  if (!deleted.size) return {manifest: original, copies, skipKeys};
  const archivedIds = journalBackupIdentityCounts(inventory);
  const deviceIds = journalBackupIdentityCounts(device.inventory);
  const destinationNotes = new Map(device.inventory.reflectionRecords.map(note => [note.id, note]));
  for (const note of inventory.reflectionRecords) {
    const tombstone = deleted.get(note.id);
    if (!tombstone || note.type !== 'sermon' || tombstone.selected_date !== note.selected_date ||
        !(isLocalEntry(note) || isEditedOfflineEntry(note)) ||
        archivedIds.get(note.id.toLowerCase()) !== 1 || deviceIds.get(note.id.toLowerCase()) !== 1) continue;
    const copy = sessionNoteCopy(note, original.snapshotId);
    if (archivedIds.has(copy.record.id)) continue;
    if (deviceIds.has(copy.record.id)) {
      const existing = destinationNotes.get(copy.record.id);
      if (deviceIds.get(copy.record.id) !== 1 || existing?.type !== 'sermon' ||
          existing.selected_date !== note.selected_date || existing.server_id != null ||
          existing.linked_account_id != null || (existing as EntryOwnership).user_id != null) continue;
    }
    copies.set(note.id, copy);
    skipKeys.add(`reflection_local:sermon:${note.selected_date}:${note.id}`);
  }
  if (!copies.size) return {manifest: original, copies, skipKeys};
  if (!planJournalBackupRestore(original.backup).valid || !planJournalBackupRestore(device).valid) throw new Error('Invalid entry locations');
  validateArchivePhotoBlocks(inventoryMediaRecords(inventory), original.assets);
  const locations = inventory.recordLocations;
  const manifest = {...original, backup: {...original.backup, inventory: {...inventory,
    reflectionRecords: inventory.reflectionRecords.map(note => copies.get(note.id)?.record ?? note),
    recordLocations: {...locations, reflectionRecords: locations.reflectionRecords.map(location => {
      const copy = copies.get(location.id);
      return copy ? {id: copy.record.id, key: copy.key} : location;
    })},
  }}, assets: original.assets.map(asset => ({...asset, ownerRecordId: copies.get(asset.ownerRecordId)?.record.id ?? asset.ownerRecordId}))};
  return {manifest, copies, skipKeys};
}

export async function compareLocalSnapshotResult(document: string, describe: Fingerprint, includeActivityCopies = false,
  scope: 'journal' | 'saved-session-note' | 'saved-session-note-copy' = 'journal',
  account?: {owner: string; checkOwner: () => Promise<unknown>}) {
  const original = verifiedSnapshot(document).manifest;
  const copy = scope === 'saved-session-note-copy';
  const token = mediaRestoreToken(document);
  const storage = createJournalRestoreStorage('');
  const before = await captureJournalForAdditions(storage, localJournalMutations);
  const device = journalBackupFromInventory(buildJournalBackupInventory(Array.from(before)));
  const recovery = scope === 'journal' ? recoverableDeletedNotes(original, device) : undefined;
  const saved = copy ? recoveredSessionNoteCopy(original) : recovery?.manifest ?? original;
  const copyIds = new Set(Array.from(recovery?.copies.values() ?? [], item => item.record.id));
  const photoLeaf = (asset: JournalBackupArchiveAssetV1) => archivedPhotoLeaf(asset,
    copy || copyIds.has(asset.ownerRecordId) ? stableId(asset.assetId, saved.snapshotId) : asset.assetId);
  // Deleted-note media may already be gone. The full before-map still protects the commit.
  let comparisonDevice = recovery?.skipKeys.size ? journalBackupFromInventory(buildJournalBackupInventory(
    Array.from(before).filter(([key]) => !recovery.skipKeys.has(key)))) : device;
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
  const linked = account && scope === 'journal' ? await reviewLinkedBackupEntries(account.owner, account.checkOwner, inventory, device.inventory, new Set(missing.keys())) : undefined;
  const draftChecks = new Map<string, Map<string, JournalBackupArchiveAssetV1>>();
  function localize<T extends {id: string} & EntryOwnership>(record: T, draft: boolean) {
    if (!draft && !missing.has(record.id)) return record;
    const localRecord = isEditedOfflineEntry(record) ? {...record, sync_status: 'local'} : record;
    if (!draft && (linked?.blocked.has(record.id) || (!isLocalEntry(localRecord) && !linked?.eligible.has(record.id)))) return record;
    const checks = new Map<string, JournalBackupArchiveAssetV1>();
    let result = localRecord;
    for (const group of backupBlockCollections(record)) {
      if (group.blocks.some(block => isAttachment(block) && block.uri && !isArchivedAttachment(block))) return localRecord;
      if (!group.blocks.some(isArchivedAttachment)) continue;
      const blocks = [];
      for (const block of group.blocks) {
        if (!isArchivedAttachment(block) || !block.uri) {blocks.push(block); continue;}
        // reviewJournalBackupEntries has verified each path against the archive inventory.
        const asset = assets.get(block.uri)!;
        const leaf = token && photoLeaf(asset);
        const uri = localPhotoCopies.get(photoIdentity(asset)) ?? (leaf && ((asset.kind === 'audio' ? 'journal-voice://' : 'journal-photo://') + leaf));
        if (!uri) {return localRecord;}
        checks.set(uri, asset);
        blocks.push({...block, uri});
      }
      result = group.replace(result, blocks);
    }
    (draft ? draftChecks : checksByEntry).set(record.id, checks);
    return result;
  }
  const plan = planJournalBackupRestore({...saved.backup, inventory: {...inventory,
    authoredDrafts: replaceMediaDrafts(inventory, draftMediaRecords(inventory).map(row => localize(row, true))),
    journalRecords: inventory.journalRecords.map(row => localize(row, false)),
    reflectionRecords: inventory.reflectionRecords.map(row => localize(row, false)),
    prayerRecords: inventory.prayerRecords.map(row => localize(row, false)),
  }});
  const photosToVerify = new Map<string, JournalBackupArchiveAssetV1>();
  const imports = new Map<string, string>();
  function includeMedia(checks: Map<string, JournalBackupArchiveAssetV1>) {
    let needsImport = false;
    checks.forEach((asset, uri) => {
      if (localPhotoCopies.has(photoIdentity(asset))) {photosToVerify.set(uri, asset);}
      else {
        imports.set(asset.assetId, photoLeaf(asset)!);
        needsImport = true;
      }
    });
    return needsImport;
  }
  missing.forEach(item => {
    item.reason = linked?.blocked.has(item.id) ? 'This identifier already belongs to another saved record.' :
      'The current account record could not be matched to this backup version.';
  });
  const additions = planMissingLocalEntries(plan, before, id => {
    const item = missing.get(id);
    if (!item) {return false;}
    const checks = checksByEntry.get(id);
    if (!checks) {
      if (!linked?.blocked.has(id)) item.reason = 'Held because an attachment could not be restored.';
      return false;
    }
    const needsImport = includeMedia(checks);
    item.reason = needsImport ? 'Ready to add with attachments from this backup.' : checks.size ? 'Ready to add with attachments already saved in this journal.' : 'Ready to add to this device.';
    return true;
  }, linked?.eligible);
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
    ...reviewWritingDraftAdditions(plan, inventory, device.inventory, groups, readyIds, new Set(draftChecks.keys())),
  ];
  for (const draft of drafts) {
    const checks = draftChecks.get(draft.key);
    if (checks) includeMedia(checks);
  }
  const reviewIds = new Set<string>(reviews.map(op => JSON.parse(op.value).id));
  const reviewIndexes = appendMissingIndexes(plan, before, reviewIds, true);
  additions.operations.push(...studies, ...routines, ...reviews, ...reviewIndexes, ...drafts);
  additions.operationCounts.index += reviewIndexes.length;
  additions.operationCounts.record += studies.length + routines.length + reviews.length + drafts.length;
  const count = additions.operationCounts.record;
  const restoredLinkedIds = new Set(Array.from(readyIds).filter(id => linked?.eligible.has(id)));
  let available = count > 0;
  const additionKeys = additions.operations.filter(op => op.kind !== 'index').map(op => op.key).sort();
  const recoveredNotes = Array.from(recovery?.copies.values() ?? []).filter(({key}) => additionKeys.includes(key));
  const recoveredSessionNotes = recoveredNotes.length;
  const addedKeys = new Set(additionKeys);
  const restoredNoteIds = new Set(inventory.recordLocations.reflectionRecords
    .filter(row => addedKeys.has(row.key))
    .map(row => row.id));
  const restoredSessionNotes = inventory.reflectionRecords.filter(row => row.type === 'sermon' && !row.deleted && restoredNoteIds.has(row.id));
  const recoveredNoteDate = recoveredNotes.length === 1 ? recoveredNotes[0].record.selected_date : undefined;
  return {groups, count, recoveredSessionNotes, recoveredNoteDate, additionKeys, availableActivityCopies: prayerDrafts.availableCopies, includeActivityCopies, held: groups.backupOnly.length - count, importsPhotos: imports.size > 0, async confirm(checkOwner?: () => Promise<unknown>) {
    if (!available) {throw new Error('Compare this backup again.');}
    available = false;
    const verifyOwner = account?.checkOwner ?? checkOwner;
    try {
      await verifyOwner?.();
      for (const [uri, asset] of Array.from(photosToVerify)) {
        const file = isManagedJournalRecording(uri) ? await resolveJournalRecording(uri) : await resolveJournalPhoto(uri);
        if (await describe(file, asset.byteLength) !== asset.byteLength + ':' + asset.sha256) {
          throw new Error('The local photo changed after comparison.');
        }
      }
      if (imports.size && token) {
        const sources = saved.assets.map(asset => [asset.byteLength, asset.sha256, imports.get(asset.assetId) ?? '-'].join('\t'));
        await verifyOwner?.();
        await restoreJournalPhotos(token, sources.join('\n'));
      }
      const result = await addReviewedJournalEntries(storage, localJournalMutations, additions, before, uuid(), verifyOwner,
        restoredLinkedIds.size && linked ? () => linked.recheck(restoredLinkedIds) : undefined);
      if (restoredSessionNotes.length) {
        emitMomentsStructuralRefresh('sermon', restoredSessionNotes[0].selected_date, restoredSessionNotes.map(note => note.id));
      }
      return result;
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
  const resolve = journalBackupPhotoResolver(inventoryMediaRecords(inventory), assets, files);
  const plan = planJournalBackupRestore({...backup, inventory: {...inventory,
    authoredDrafts: replaceMediaDrafts(inventory, draftMediaRecords(inventory).map(resolve)),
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
      !note.deleted && (isLocalEntry(note) || isEditedOfflineEntry(note))) return withOriginalSessionTitle(note);
}

function verifySavedSessionNote(manifest: JournalBackupArchiveManifestV1, snapshotId: string) {
  const note = restorableSessionNote(manifest);
  if (manifest.snapshotId !== snapshotId || !note) {
    throw new Error('This backup does not contain the selected Session Note.');
  }
  if (!planJournalBackupRestore(manifest.backup).valid) throw new Error('Invalid restore mapping');
  validateArchivePhotoBlocks([note], manifest.assets);
  return {title: note.title || 'Session Note', date: note.selected_date, photos: manifest.assets.filter(asset => asset.kind === 'image').length};
}

export function inspectLocalSnapshotResult(result: string, expectedSnapshotId?: string) {
  const {manifest, containerBytes} = verifiedSnapshot(result);
  const {backup, assets, totals, createdAt, snapshotId} = manifest;
  const note = restorableSessionNote(manifest);
  if (expectedSnapshotId !== undefined && snapshotId !== expectedSnapshotId) throw new Error('Unexpected backup version');
  const plan = planJournalBackupRestore(backup);
  if (!plan.valid) {throw new Error('Invalid restore mapping');}
  const inventory = backup.inventory;
  const records = inventoryMediaRecords(inventory);
  validateArchivePhotoBlocks(records, assets);
  const unavailableFiles = new Set<string>();
  for (const record of records) {
    for (const group of backupBlockCollections(record)) {
      for (const block of group.blocks) {
        if (isAttachment(block) && block.uri && !isArchivedAttachment(block)) unavailableFiles.add(block.uri);
      }
    }
  }
  return {
    createdAt, containerBytes, records: totals.records, unavailableAttachments: unavailableFiles.size,
    photos: assets.filter(asset => asset.kind === 'image').length, recordings: assets.filter(asset => asset.kind === 'audio').length, photoBytes: assets.reduce((sum, asset) => sum + (asset.kind === 'image' ? asset.byteLength : 0), 0),
    sessionNote: note ? {title: note.title || 'Session Note', date: note.selected_date} : undefined,
    ...journalSnapshotSections(inventory),
  };
}

export function journalSnapshotSections(inventory: JournalBackupEnvelopeV1['inventory']) {
  const sessionNotes = inventory.reflectionRecords.filter(row => row.type === 'sermon');
  const savedSessionNotes = sessionNotes.filter(row => !row.deleted).length;
  const entrySections: Record<string, number> = {
    'Journal records': inventory.journalRecords.length,
    'Session Notes': savedSessionNotes,
    'Session Note deletion records': sessionNotes.length - savedSessionNotes,
    'Reflections': inventory.reflectionRecords.length - sessionNotes.length,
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
    entrySections: Object.entries(entrySections).filter(([, count]) => count > 0),
    fileOnlySections: Object.entries(fileOnlySections).filter(([, count]) => count > 0),
  };
}
