import type {LocalReflectionEntry} from '../storage/reflectionStorage';

const oldSuffix = ' (recovered copy)';

// Earlier restores used a snapshot-derived UUID (v5) and appended this suffix
// every time. Notes created in the editor use v4. Read old copies in place.
export function withOriginalSessionTitle<T extends LocalReflectionEntry>(note: T): T {
  if (note.type !== 'sermon' || note.version !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(note.id) ||
      !note.title?.endsWith(oldSuffix) || note.metadata?.literalRecoverySuffix === true) return note;
  return {...note, title: note.title.replace(/(?: \(recovered copy\))+$/, '')};
}

export function restoredSessionNote(source: LocalReflectionEntry, id: string): LocalReflectionEntry {
  const note = withOriginalSessionTitle(source);
  const record = {...note, id, version: 1, sync_status: 'local' as const};
  // Preserve even a deliberately authored title that happens to use the old wording.
  if (record.title?.endsWith(oldSuffix)) {
    record.metadata = {...record.metadata, literalRecoverySuffix: true};
  }
  return record;
}
