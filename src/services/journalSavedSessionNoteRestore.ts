import archive from '../native/NativeJournalArchiveCrypto';
import {compareLocalSnapshotResult, inspectSavedSessionNoteDocument, mediaRestoreToken} from '../dev/prepareJournalPhotoManifest';

export async function restoreSavedSessionNote(document: string, snapshotId: string, destination: 'original' | 'copy',
  checkOwner: () => Promise<unknown>) {
  const token = mediaRestoreToken(document);
  try {
    const note = inspectSavedSessionNoteDocument(document, snapshotId);
    await checkOwner();
    const review = await compareLocalSnapshotResult(document,
      (uri, remaining) => archive.describeLocalPickerPhoto(uri, remaining), false, destination === 'copy' ? 'saved-session-note-copy' : 'saved-session-note');
    if (review.count === 0 && review.groups.matching.length === 1) return {note, added: false};
    if (review.count !== 1 || review.held || review.groups.backupOnly.length !== 1) {
      throw new Error('This note could not be added. Check for a different version on this device.');
    }
    await checkOwner();
    await review.confirm(checkOwner);
    return {note, added: true};
  } finally {
    if (token) await archive.readLocalRestoreFrame(token, true);
  }
}
