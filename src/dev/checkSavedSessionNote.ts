import {v4} from 'uuid';
import * as practice from './prepareSignedPractice';
import archive from '../native/NativeJournalArchiveCrypto';
import {readFirstDeviceRecord, type RecoveryWrapper} from './firstDeviceVaultRecord';
import {getAllLocalReflectionsByType, getLocalReflection, type LocalReflectionEntry} from '../storage/reflectionStorage';
import {isLocalEntry, isEditedOfflineEntry} from '../services/compareJournalBackupEntries';
import {buildJournalBackupInventory} from '../services/journalBackupInventory';
import {journalBackupFromInventory} from '../services/journalBackupContract';
import {compareLocalSnapshotResult, mediaRestoreToken, inspectLocalSnapshotResult, inspectSavedSessionNoteDocument, prepareJournalPhotoExport} from './prepareJournalPhotoManifest';

export type Note = Pick<LocalReflectionEntry, 'id' | 'selected_date' | 'title'>;

function eligible(note: LocalReflectionEntry) {
  return !note.deleted && note.type === 'sermon' && (isLocalEntry(note) || isEditedOfflineEntry(note));
}

function vaultBinding(owner: string, wrapper: RecoveryWrapper, input: string, snapshotId: string) {
  const code = input.replace(/[-\s]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(code)) throw new Error('Check the saved recovery code.');
  return [owner.replace(/-/g, ''), wrapper.vaultId.replace(/-/g, ''), code,
    wrapper.wrapped, snapshotId.replace(/-/g, '')] as const;
}

async function withSavedSessionNote<T>(owner: string, selection: Note, input: string, wrapper: RecoveryWrapper,
  consume: (leaf: string, snapshotId: string, photos: number, note: LocalReflectionEntry) => Promise<T>) {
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
    return await consume(leaf, manifest.snapshotId, summary.photos, note);
  } finally {
    await archive.discardVaultSnapshot(leaf);
  }
}

export async function checkSavedSessionNote(owner: string, selection: Note, input: string) {
  const record = await readFirstDeviceRecord(owner);
  if (!record) throw new Error('Set up the first practice phone before opening its vault.');
  return withSavedSessionNote(owner, selection, input, record.wrapper, async (_leaf, _id, photos) => photos);
}

export async function uploadSavedPracticeSessionNote(owner: string, selection: Note, input: string,
  expectedRevision?: string) {
  const wrapper = await practice.readPairedPracticeVault(owner);
  return uploadWithWrapper(owner, selection, input, wrapper, expectedRevision);
}

async function uploadWithWrapper(owner: string, selection: Note, input: string, wrapper: RecoveryWrapper,
  expectedRevision?: string, authorization?: string) {
  return withSavedSessionNote(owner, selection, input, wrapper, async (leaf, snapshotId, photos, note) => {
    if (expectedRevision) {
      const queue: typeof import('./savedNoteEditQueue') = require('./savedNoteEditQueue');
      const current = await queue.savedNoteEditStatus(owner, selection);
      if (queue.savedNoteRevision(note) !== expectedRevision || current.revision !== expectedRevision) {
        throw new Error('The queued edit changed. Choose the note again before uploading.');
      }
    }
    const ciphertext = await archive.encodePracticeVaultFile(leaf);
    await practice.uploadPracticePhotoArchive({owner, snapshotId, ciphertext, ...(expectedRevision ? {editRevision: expectedRevision} : {}), ...(authorization ? {authorization} : {})});
    return {snapshotId, photos};
  });
}

async function readSavedPracticeSessionNote(owner: string, snapshotId: string, input: string, destination: 'preview' | 'original' | 'copy') {
  const addToJournal = destination !== 'preview';
  const wrapper = await practice.readPairedPracticeVault(owner);
  const binding = vaultBinding(owner, wrapper, input, snapshotId);
  const ciphertext = await practice.downloadPairedPracticeFile(owner, snapshotId);
  const leaf = await archive.stagePracticeVaultDownload(ciphertext);
  try {
    const document = addToJournal
      ? await archive.prepareVaultSnapshotImport(...binding, leaf)
      : await archive.previewVaultSnapshot(...binding, leaf);
    const token = addToJournal ? mediaRestoreToken(document) : undefined;
    try {
      const note = inspectSavedSessionNoteDocument(document, snapshotId);
      await practice.confirmPairedPracticeOwner(owner);
      if (!addToJournal) return {note, added: false};
      const review = await compareLocalSnapshotResult(document,
        (uri, remaining) => archive.describeLocalPickerPhoto(uri, remaining), false, destination === 'copy' ? 'saved-session-note-copy' : 'saved-session-note');
      if (review.count === 0 && review.groups.matching.length === 1) return {note, added: false};
      if (review.count !== 1 || review.held || review.groups.backupOnly.length !== 1) {
        throw new Error('This note could not be added. Check for a different version on this device.');
      }
      await practice.confirmPairedPracticeOwner(owner);
      await review.confirm();
      return {note, added: true};
    } finally {
      if (token) await archive.readLocalRestoreFrame(token, true);
    }
  } finally {
    await archive.discardVaultSnapshot(leaf);
  }
}

export async function reopenSavedPracticeSessionNote(owner: string, snapshotId: string, input: string) {
  return (await readSavedPracticeSessionNote(owner, snapshotId, input, 'preview')).note;
}

export function addSavedPracticeSessionNote(owner: string, snapshotId: string, input: string, destination: 'original' | 'copy' = 'original') {
  return readSavedPracticeSessionNote(owner, snapshotId, input, destination);
}

export async function listSavedSessionNotes(): Promise<Note[]> {
  const entries = await getAllLocalReflectionsByType('sermon');
  return entries.filter(eligible).map(({id, selected_date, title}) => ({id, selected_date, title}));
}


type LocalAuthorization = {secret: string; wrapped: string; vaultId: string; fingerprint: string};
const legacyKeyService = (owner: string) => 'app.journal.sifia.qa.auto-note.' + owner;
const keyService = (owner: string, note: Note) =>
  legacyKeyService(owner) + '.' + encodeURIComponent(note.selected_date) + '.' + encodeURIComponent(note.id);
const keychain = () => require('react-native-keychain') as typeof import('react-native-keychain');
const editQueue = () => require('./savedNoteEditQueue') as typeof import('./savedNoteEditQueue');

async function protectedVaultCredential(owner: string, input: string): Promise<LocalAuthorization> {
  const wrapper = await practice.readPairedPracticeVault(owner);
  const code = input.replace(/[-\s]/g, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(code)) throw new Error('Check the saved recovery code.');
  const parts = (await archive.wrapPracticeVaultForDevice(owner.replace(/-/g, ''), wrapper.vaultId.replace(/-/g, ''), code, wrapper.wrapped)).split(':');
  if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(parts[0]) || !/^01[a-f0-9]{144}$/.test(parts[1])) {
    throw new Error('Could not protect the vault on this phone.');
  }
  return {secret: parts[0], wrapped: parts[1], vaultId: wrapper.vaultId, fingerprint: wrapper.fingerprint};
}

async function storeCredential(service: string, authorization: string, record: LocalAuthorization) {
  const keys = keychain();
  if (!await keys.setGenericPassword(authorization, JSON.stringify(record), {service,
    accessible: keys.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY, securityLevel: keys.SECURITY_LEVEL.SECURE_SOFTWARE, cloudSync: false})) {
    throw new Error('Could not save the device credential.');
  }
}

export async function enableAutomaticSavedNote(owner: string, selection: Note, input: string) {
  const record = await protectedVaultCredential(owner, input);
  const authorization = await editQueue().authorizeWatchedNote(owner, selection);
  await storeCredential(keyService(owner, selection), authorization, record);
}

const newNoteService = (owner: string, credential: string) =>
  'app.journal.sifia.qa.new-notes.' + owner + '.' + credential;

export async function setAutomaticNewNotes(owner: string, input?: string) {
  const credential = input === undefined ? undefined : v4();
  if (credential && input !== undefined) {
    const record = await protectedVaultCredential(owner, input);
    await storeCredential(newNoteService(owner, credential), credential, record);
  }
  let previous: string | undefined;
  try {
    previous = await editQueue().replaceNewNoteConsent(owner, credential);
  } catch (error) {
    if (credential) await keychain().resetGenericPassword({service: newNoteService(owner, credential)});
    throw error;
  }
  if (previous) await keychain().resetGenericPassword({service: newNoteService(owner, previous)});
}

export async function forgetAutomaticSavedNote(owner: string, note: Note, removedAuthorization?: string) {
  const keys = keychain();
  await keys.resetGenericPassword({service: keyService(owner, note)});
  if (removedAuthorization) {
    const service = legacyKeyService(owner);
    const previous = await keys.getGenericPassword({service, cloudSync: false});
    if (previous && previous.username === removedAuthorization) await keys.resetGenericPassword({service});
  }
}

async function uploadQueuedRevision(owner: string, note: Note & {authorization: string; deviceConsent?: string}) {
  const {revision} = await editQueue().savedNoteEditStatus(owner, note);
  if (!revision) return;
  const keys = keychain();
  const credentials = note.deviceConsent
    ? await keys.getGenericPassword({service: newNoteService(owner, note.deviceConsent), cloudSync: false})
    : await keys.getGenericPassword({service: keyService(owner, note), cloudSync: false})
    || await keys.getGenericPassword({service: legacyKeyService(owner), cloudSync: false});
  if (!credentials || credentials.username !== (note.deviceConsent ?? note.authorization)) return;
  const local: LocalAuthorization = JSON.parse(credentials.password);
  const remote = await practice.readPairedPracticeVault(owner);
  if (local.vaultId !== remote.vaultId || local.fingerprint !== remote.fingerprint) {
    throw new Error('Set up automatic backup again for the current vault.');
  }
  await uploadWithWrapper(owner, note, local.secret, {...remote, wrapped: local.wrapped}, revision, note.authorization);
}

// Saves and foreground events can overlap. Coalesce them while an immutable
// snapshot is in flight, then check once more for a newer saved revision.
const drains = new Map<string, {again: boolean; done: Promise<void>}>();
export function resumeAutomaticSavedNote(owner: string): Promise<void> {
  const current = drains.get(owner);
  if (current) { current.again = true; return current.done; }
  const state = {again: false, done: Promise.resolve()};
  drains.set(owner, state);
  state.done = (async () => {
    do {
      state.again = false;
      await practice.resumePendingSavedNoteUpload(owner);
      let firstFailure: unknown;
      for (const note of await editQueue().pendingAutomaticNotes(owner)) {
        try {
          await uploadQueuedRevision(owner, note);
        } catch (error) {
          firstFailure ??= error;
        }
      }
      if (firstFailure && !state.again) throw firstFailure;
    } while (state.again);
  })().finally(() => drains.delete(owner));
  return state.done;
}
