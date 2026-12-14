import {v5 as contentId} from 'uuid';
import archive from '../native/NativeJournalArchiveCrypto';
import {journalUuid, type RecoveryWrapper} from './journalRecoveryWrapper';
import {getAllLocalReflectionsByType, getLocalReflection, type LocalReflectionEntry} from '../storage/reflectionStorage';
import {isLocalEntry, isEditedOfflineEntry} from './compareJournalBackupEntries';
import {buildJournalBackupInventory, legacyBackupKeyBelongsTo} from './journalBackupInventory';
import {createJournalBackup, journalBackupFromInventory, type JournalBackupEnvelopeV1} from './journalBackupContract';
import {inspectLocalSnapshotResult, journalSnapshotSections, prepareJournalPhotoExport} from '../dev/prepareJournalPhotoManifest';

export type Note = Pick<LocalReflectionEntry, 'id' | 'selected_date' | 'title'>;

function eligible(note: LocalReflectionEntry) {
  return !note.deleted && note.type === 'sermon' && (isLocalEntry(note) || isEditedOfflineEntry(note));
}

export function vaultBinding(owner: string, wrapper: RecoveryWrapper, input: string, snapshotId: string) {
  const code = input.replace(/[-\s]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(code)) throw new Error('Check the saved recovery code.');
  return [owner.replace(/-/g, ''), wrapper.vaultId.replace(/-/g, ''), code,
    wrapper.wrapped, snapshotId.replace(/-/g, '')] as const;
}

export async function withSavedSessionNote<T>(owner: string, selection: Note, input: string, wrapper: RecoveryWrapper,
  consume: (snapshot: {leaf: string; snapshotId: string; photos: number; note: LocalReflectionEntry; containerBytes: number}) => Promise<T>) {
  const note = await getLocalReflection(selection.id, 'sermon', selection.selected_date);
  if (!note || !eligible(note) || note.id !== selection.id || note.selected_date !== selection.selected_date) {
    throw new Error('This Session Note is no longer available.');
  }
  const inventory = buildJournalBackupInventory([[`reflection_local:sermon:${note.selected_date}:${note.id}`, JSON.stringify(note)]]);
  const prepared = await prepareSnapshot(journalBackupFromInventory(inventory));
  return withSnapshot(owner, input, wrapper, prepared, snapshot => consume({...snapshot, note}));
}

export type StagedJournalSnapshot = {leaf: string; snapshotId: string; photos: number; containerBytes: number};
type Consume<T> = (snapshot: StagedJournalSnapshot) => Promise<T>;

export class JournalBackupOwnershipError extends Error {
  constructor() {
    super('Journal could not match all records on this phone to your account. You can still choose an individual local Session Note.');
    this.name = 'JournalBackupOwnershipError';
  }
}

function checkInventoryOwner(owner: string, inventory: JournalBackupEnvelopeV1['inventory']) {
  const legacy = inventory.legacyAuthoredContent;
  if ([...legacy.reflectionLogs, ...legacy.journalRecords].some(({key}) => !legacyBackupKeyBelongsTo(key, owner))) {
    throw new JournalBackupOwnershipError();
  }
  function check(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const field of ['user_id', 'linked_account_id', 'account_id', 'userId', 'accountId', 'ownerId', 'owner_id']) {
      const id = record[field];
      if (id != null && (typeof id !== 'string' || id.toLowerCase() !== owner.toLowerCase())) throw new JournalBackupOwnershipError();
    }
    if (record.server_id != null && record.user_id == null && record.linked_account_id == null) throw new JournalBackupOwnershipError();
    Object.values(record).forEach(check);
  }
  check(inventory);
}

export async function prepareSubscriberJournal(owner: string) {
  if (!journalUuid.test(owner)) throw new JournalBackupOwnershipError();
  const backup = await createJournalBackup();
  checkInventoryOwner(owner, backup.inventory);
  return {owner, backup, ...journalSnapshotSections(backup.inventory)};
}

export type SubscriberJournal = Awaited<ReturnType<typeof prepareSubscriberJournal>>;

function prepareSnapshot(backup: JournalBackupEnvelopeV1) {
  return prepareJournalPhotoExport(backup, (uri, remaining) => archive.describeLocalPickerPhoto(uri, remaining));
}

export async function withSubscriberJournal(owner: string, selection: SubscriberJournal, input: string,
  wrapper: RecoveryWrapper, byteLimit: number, consume: Consume<boolean>,
  automatic?: {lastRevision: string | null; onRevision: (revision: string) => void}) {
  if (selection.owner !== owner) throw new JournalBackupOwnershipError();
  const prepared = await prepareSnapshot(selection.backup);
  // Photo payloads alone can already exceed the transfer limit. Enqueue checks
  // the exact encrypted size including manifest and framing.
  if (prepared.manifest.totals.assetBytes >= byteLimit) return false;
  if (automatic) {
    // File paths can stay the same when the media bytes change. Match the
    // stable inventory and media digests, excluding generated IDs and dates.
    const media = prepared.manifest.assets.map(asset => [asset.ownerRecordId, asset.byteLength, asset.sha256]);
    const revision = contentId(JSON.stringify([selection.backup.schemaVersion, selection.backup.inventory, media]), wrapper.vaultId);
    if (automatic.lastRevision === revision) return true;
    automatic.onRevision(revision);
  }
  return withSnapshot(owner, input, wrapper, prepared, consume);
}

async function withSnapshot<T>(owner: string, input: string, wrapper: RecoveryWrapper,
  {manifest, sources}: Awaited<ReturnType<typeof prepareSnapshot>>, consume: Consume<T>) {
  const binding = vaultBinding(owner, wrapper, input, manifest.snapshotId);
  const original = JSON.stringify(manifest);
  const path = await archive.stageVaultSnapshot(...binding, original, sources);
  const leaf = path.slice(path.lastIndexOf('/') + 1);
  try {
    const document = await archive.previewVaultSnapshot(...binding, leaf);
    const summary = inspectLocalSnapshotResult(document, manifest.snapshotId);
    if (document.slice(document.indexOf('\n') + 1) !== original || summary.records !== manifest.totals.records) {
      throw new Error('The reopened backup did not match the original.');
    }
    return await consume({leaf, snapshotId: manifest.snapshotId, photos: summary.photos, containerBytes: summary.containerBytes});
  } finally {
    await archive.discardVaultSnapshot(leaf);
  }
}

export async function listSavedSessionNotes(): Promise<Note[]> {
  const entries = await getAllLocalReflectionsByType('sermon');
  return entries.filter(eligible).map(({id, selected_date, title}) => ({id, selected_date, title}));
}
