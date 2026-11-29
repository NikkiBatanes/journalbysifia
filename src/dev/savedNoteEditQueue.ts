// Track only revision identifiers. The journal remains the sole local copy of the note.
import {v4, v5} from 'uuid';
import {openEncryptedPracticeDatabase} from './practiceUploadQueue';
import {isSavedNotePracticeAccount} from './savedNotePracticeAccount';
import {getLocalReflection, isLocalReflectionIndexed, type LocalReflectionEntry} from '../storage/reflectionStorage';
import {localJournalMutations} from '../storage/journalMutationCoordinator';
import {isEditedOfflineEntry, isLocalEntry} from '../services/compareJournalBackupEntries';
import {supabase} from '../services/supabaseClient';
import type {Note} from './checkSavedSessionNote';

// A deterministic change identifier for local equality checks. Device/account
// authorization and archive integrity are verified independently during upload.
export const savedNoteRevision = (note: LocalReflectionEntry) =>
  v5(JSON.stringify(note), '32aac05e-0297-4685-9205-b82d280abcc6');

type Database = Awaited<ReturnType<typeof openEncryptedPracticeDatabase>>;

const createTable = `CREATE TABLE IF NOT EXISTS watched_note (
  owner TEXT NOT NULL, id TEXT NOT NULL, date TEXT NOT NULL,
  prior TEXT, candidate TEXT, authorization TEXT UNIQUE, device_consent TEXT,
  PRIMARY KEY (owner,id,date)
)`;

async function openWatchTable(db: Database) {
  await db.execute(createTable);
  const columns = (await db.execute('PRAGMA table_info(watched_note)')).rows;
  await db.execute('CREATE TABLE IF NOT EXISTS new_note_consent (owner TEXT PRIMARY KEY, credential TEXT NOT NULL)');
  if (columns.some(column => column.name === 'id' && column.pk === 2)) {
    if (!columns.some(column => column.name === 'device_consent')) {
      await db.execute('ALTER TABLE watched_note ADD COLUMN device_consent TEXT');
    }
    return;
  }
  await db.execute('BEGIN IMMEDIATE');
  try {
    await db.execute('ALTER TABLE watched_note RENAME TO single_watched_note');
    await db.execute(createTable);
    const authorization = columns.some(column => column.name === 'authorization') ? 'authorization' : 'NULL';
    await db.execute(`INSERT INTO watched_note (owner,id,date,prior,candidate,authorization)
      SELECT owner,id,date,prior,candidate,${authorization} FROM single_watched_note`);
    await db.execute('DROP TABLE single_watched_note');
    await db.execute('COMMIT');
  } catch (error) {
    await db.execute('ROLLBACK');
    throw error;
  }
}

async function withQueue<T>(owner: string, work: (db: Database) => Promise<T>) {
  const user = (await supabase.auth.getSession()).data.session?.user;
  if (!__DEV__ || user?.id !== owner || !isSavedNotePracticeAccount(user)) {
    throw new Error('Sign in to the saved-note practice account.');
  }
  const db = await openEncryptedPracticeDatabase('journal-cloud-practice-edits.sqlite');
  try {
    await openWatchTable(db);
    return await work(db);
  } finally {
    db.close();
  }
}

export function newNoteConsent(owner: string) {
  return localJournalMutations.runExclusive(() => withQueue(owner, async db => {
    const [row] = (await db.execute('SELECT credential FROM new_note_consent WHERE owner=?', [owner])).rows;
    return typeof row?.credential === 'string' ? row.credential : undefined;
  }));
}

// Each opt-in gets a new credential. Removing consent also invalidates
// outstanding automatic uploads for notes enrolled under that consent.
export function replaceNewNoteConsent(owner: string, credential?: string) {
  return localJournalMutations.runExclusive(() => withQueue(owner, async db => {
    await db.execute('BEGIN IMMEDIATE');
    try {
      let unused: string | undefined;
      if (credential) {
        const inserted = await db.execute('INSERT INTO new_note_consent (owner,credential) VALUES (?,?) ON CONFLICT(owner) DO NOTHING RETURNING owner', [owner, credential]);
        if (!inserted.rows.length) unused = credential;
      } else {
        const [previous] = (await db.execute('DELETE FROM new_note_consent WHERE owner=? RETURNING credential', [owner])).rows;
        unused = typeof previous?.credential === 'string' ? previous.credential : undefined;
        await db.execute('DELETE FROM watched_note WHERE owner=? AND device_consent IS NOT NULL', [owner]);
      }
      await db.execute('COMMIT');
      return unused;
    } catch (error) {
      await db.execute('ROLLBACK');
      throw error;
    }
  }));
}

// Called only by the editor on the first local save, under the journal lock.
export async function prepareNewSavedNote(owner: string, note: LocalReflectionEntry) {
  if (note.type !== 'sermon' || note.version !== 1 || !isLocalEntry(note)) return;
  await withQueue(owner, async db => {
    await db.execute(`INSERT INTO watched_note (owner,id,date,candidate,authorization,device_consent)
      SELECT owner,?,?,?,?,credential FROM new_note_consent WHERE owner=?`,
      [note.id, note.selected_date, savedNoteRevision(note), v4(), owner]);
  });
}

export function setSavedNoteWatch(owner: string, selection: Note, enabled: boolean) {
  return localJournalMutations.runExclusive(() => withQueue(owner, async db => {
    if (!enabled) {
      const [removed] = (await db.execute('DELETE FROM watched_note WHERE owner=? AND id=? AND date=? RETURNING authorization',
        [owner, selection.id, selection.selected_date])).rows;
      return typeof removed?.authorization === 'string' ? removed.authorization : undefined;
    }
    const note = await getLocalReflection(selection.id, 'sermon', selection.selected_date);
    if (!note || note.type !== 'sermon' || !(isLocalEntry(note) || isEditedOfflineEntry(note))) {
      throw new Error('Choose a local practice Session Note.');
    }
    // Re-selecting the same note preserves its pending revision.
    await db.execute('INSERT INTO watched_note (owner,id,date) VALUES (?,?,?) ON CONFLICT(owner,id,date) DO NOTHING',
      [owner, selection.id, selection.selected_date]);
  }));
}

// Caller holds the local journal write lock. Writing the candidate first makes
// a crash after the journal commit recoverable. Readers compare the exact saved
// record, so a failed save can never make the attempted edit eligible.
export async function prepareSavedNoteEdit(owner: string, next: LocalReflectionEntry) {
  if (next.type !== 'sermon' || !isEditedOfflineEntry(next)) return;
  await withQueue(owner, async db => {
    const params = [owner, next.id, next.selected_date];
    if (!(await db.execute('SELECT 1 FROM watched_note WHERE owner=? AND id=? AND date=?', params)).rows.length) return;
    const current = await getLocalReflection(next.id, 'sermon', next.selected_date);
    if (!current) return;
    const previous = savedNoteRevision(current);
    await db.execute('UPDATE watched_note SET prior=CASE WHEN candidate=? OR prior=? THEN ? END,candidate=? WHERE owner=? AND id=? AND date=?',
      [previous, previous, previous, savedNoteRevision(next), ...params]);
  });
}

export function savedNoteEditStatus(owner: string, selection: Note) {
  return localJournalMutations.runExclusive(() => withQueue(owner, async db => {
    const note = await getLocalReflection(selection.id, 'sermon', selection.selected_date);
    const current = note ? savedNoteRevision(note) : null;
    const [row] = (await db.execute('SELECT (candidate=? OR prior=?) AS queued,device_consent FROM watched_note WHERE owner=? AND id=? AND date=?',
      [current, current, owner, selection.id, selection.selected_date])).rows;
    const queued = row?.queued === 1 && (!row.device_consent ||
      await isLocalReflectionIndexed(selection.id, 'sermon', selection.selected_date));
    return {watched: Boolean(row), queued, ...(queued && current ? {revision: current} : {})};
  }));
}

export function acknowledgeSavedNoteEdit(owner: string, value: string) {
  return localJournalMutations.runExclusive(() => withQueue(owner, async db => {
    await db.execute('UPDATE watched_note SET prior=CASE WHEN prior=? THEN NULL ELSE prior END,candidate=CASE WHEN candidate=? THEN NULL ELSE candidate END WHERE owner=? AND (prior=? OR candidate=?)',
      [value, value, owner, value, value]);
  }));
}


export function authorizeWatchedNote(owner: string, selection: Note) {
  return localJournalMutations.runExclusive(() => withQueue(owner, async db => {
    const authorization = v4();
    const row = (await db.execute('UPDATE watched_note SET authorization=?,device_consent=NULL WHERE owner=? AND id=? AND date=? RETURNING id',
      [authorization, owner, selection.id, selection.selected_date])).rows[0];
    if (!row) throw new Error('Select this note for queued edits first.');
    return authorization;
  }));
}

export function pendingAutomaticNotes(owner: string) {
  return localJournalMutations.runExclusive(() => withQueue(owner, async db => {
    const rows = (await db.execute(`SELECT id,date,authorization,device_consent FROM watched_note WHERE owner=?
      AND authorization IS NOT NULL AND (candidate IS NOT NULL OR prior IS NOT NULL) ORDER BY date,id`, [owner])).rows;
    return rows.map(row => ({id: String(row.id), selected_date: String(row.date), authorization: String(row.authorization),
      ...(typeof row.device_consent === 'string' ? {deviceConsent: row.device_consent} : {})}));
  }));
}

export function hasNoteAuthorization(owner: string, authorization: string) {
  return localJournalMutations.runExclusive(() => withQueue(owner, async db =>
    (await db.execute('SELECT 1 FROM watched_note WHERE owner=? AND authorization=?', [owner, authorization])).rows.length === 1));
}
