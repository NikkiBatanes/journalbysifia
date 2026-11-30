import archive from '../native/NativeJournalArchiveCrypto';
import type {RecoveryWrapper} from './journalRecoveryWrapper';
import {getAllLocalReflectionsByType, getLocalReflection, type LocalReflectionEntry} from '../storage/reflectionStorage';
import {isLocalEntry, isEditedOfflineEntry} from './compareJournalBackupEntries';
import {buildJournalBackupInventory} from './journalBackupInventory';
import {journalBackupFromInventory} from './journalBackupContract';
import {inspectLocalSnapshotResult, prepareJournalPhotoExport} from '../dev/prepareJournalPhotoManifest';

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
  const {manifest, sources} = await prepareJournalPhotoExport(journalBackupFromInventory(inventory),
    (uri, remaining) => archive.describeLocalPickerPhoto(uri, remaining));
  const binding = vaultBinding(owner, wrapper, input, manifest.snapshotId);
  const original = JSON.stringify(manifest);
  const path = await archive.stageVaultSnapshot(...binding, original, sources);
  const leaf = path.slice(path.lastIndexOf('/') + 1);
  try {
    const document = await archive.previewVaultSnapshot(...binding, leaf);
    const summary = inspectLocalSnapshotResult(document);
    if (document.slice(document.indexOf('\n') + 1) !== original || summary.records !== 1) {
      throw new Error('The reopened note did not match the original.');
    }
    return await consume({leaf, snapshotId: manifest.snapshotId, photos: summary.photos, note, containerBytes: summary.containerBytes});
  } finally {
    await archive.discardVaultSnapshot(leaf);
  }
}

export async function listSavedSessionNotes(): Promise<Note[]> {
  const entries = await getAllLocalReflectionsByType('sermon');
  return entries.filter(eligible).map(({id, selected_date, title}) => ({id, selected_date, title}));
}
