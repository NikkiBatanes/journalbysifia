import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {supabase} from '../../services/supabaseClient';
import {createLocalReflection, updateLocalReflection} from '../../storage/reflectionStorage';
import {prepareNewSavedNote, replaceNewNoteConsent, newNoteConsent, authorizeWatchedNote, pendingAutomaticNotes, hasNoteAuthorization, acknowledgeSavedNoteEdit, prepareSavedNoteEdit, savedNoteRevision, savedNoteEditStatus, setSavedNoteWatch} from '../savedNoteEditQueue';

jest.mock('uuid', () => jest.requireActual(require('node:path').join(process.cwd(), 'node_modules/uuid/dist/cjs/index.js')));
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../../services/supabaseClient', () => ({supabase: {auth: {getSession: jest.fn()}}}));
jest.mock('../practiceUploadQueue', () => ({
  openEncryptedPracticeDatabase: (name: string) => {
    const db = new (require('node:sqlite').DatabaseSync)(require('node:path').join(mockDirectory, name));
    return {execute: (sql: string, args = []) => ({rows: db.prepare(sql).all(...args)}), close: () => db.close()};
  },
}));

let mockDirectory: string;
const owner = 'cec56f15-6a72-428a-bf78-a7ac123b701b';
const prepare = (next: Parameters<typeof prepareSavedNoteEdit>[1]) => prepareSavedNoteEdit(owner, next);
const create = () => createLocalReflection({type: 'sermon', selected_date: '2026-11-29', content: 'test'});
const signIn = (id: string) => (supabase.auth.getSession as jest.Mock).mockResolvedValue({data: {
  session: {user: {id, email: 'journal-note-pair-qa-55@example.org', email_confirmed_at: 'confirmed'}},
}});
beforeEach(async () => {
  mockDirectory = mkdtempSync(join(tmpdir(), 'saved-edit-'));
  await AsyncStorage.clear();
  signIn(owner);
});
afterEach(() => rmSync(mockDirectory, {recursive: true, force: true}));

it('queues only the selected saved revision and preserves later edits when an earlier upload finishes', async () => {
  const note = await create(), other = await create();
  await setSavedNoteWatch(owner, note, true);
  expect(await savedNoteEditStatus(owner, note)).toEqual({watched: true, queued: false});
  const edited = await updateLocalReflection({...note, content: 'first'}, prepare);
  await updateLocalReflection(other, prepare);
  expect(await savedNoteEditStatus(owner, edited)).toMatchObject({watched: true, queued: true});
  expect(await savedNoteEditStatus(owner, other)).toEqual({watched: false, queued: false});
  const latest = await updateLocalReflection({...edited, content: 'second'}, prepare);
  await setSavedNoteWatch(owner, latest, true);
  await acknowledgeSavedNoteEdit(owner, savedNoteRevision(edited));
  expect((await savedNoteEditStatus(owner, latest)).queued).toBe(true);
  await acknowledgeSavedNoteEdit(owner, savedNoteRevision(latest));
  expect((await savedNoteEditStatus(owner, latest)).queued).toBe(false);
});

it('preserves the saved revision when interrupted between the two writes', async () => {
  const note = await create();
  await setSavedNoteWatch(owner, note, true);
  const saved = await updateLocalReflection(note, prepare);
  await expect(updateLocalReflection({...saved, content: 'unsaved'}, async next => {
    await prepare(next);
    throw Error('interrupted');
  })).rejects.toThrow('interrupted');
  expect((await savedNoteEditStatus(owner, saved)).queued).toBe(true);
  await acknowledgeSavedNoteEdit(owner, savedNoteRevision(saved));
  expect((await savedNoteEditStatus(owner, saved)).queued).toBe(false);
});

it('excludes signed-out edits and clears pending edits after opting out', async () => {
  const note = await create(), other = await create();
  await setSavedNoteWatch(owner, note, true);
  const saved = await updateLocalReflection(note, prepare);
  signIn('other');
  await expect(savedNoteEditStatus(owner, saved)).rejects.toThrow('Sign in');
  await updateLocalReflection({...saved, content: 'private local edit'});
  signIn(owner);
  expect((await savedNoteEditStatus(owner, saved)).queued).toBe(false);
  await setSavedNoteWatch(owner, other, true);
  expect((await savedNoteEditStatus(owner, saved)).watched).toBe(true);
  await updateLocalReflection(other, prepare);
  await setSavedNoteWatch(owner, other, false);
  expect(await savedNoteEditStatus(owner, other)).toEqual({watched: false, queued: false});
});

it('tracks independent edits and invalidates only the removed note’s authorization', async () => {
  const a = await create(), b = await create();
  await setSavedNoteWatch(owner, a, true);
  await setSavedNoteWatch(owner, b, true);
  const tokenA = await authorizeWatchedNote(owner, a);
  const tokenB = await authorizeWatchedNote(owner, b);
  expect(await pendingAutomaticNotes(owner)).toEqual([]);
  const editedA = await updateLocalReflection(a, prepare);
  await updateLocalReflection(b, prepare);
  expect((await pendingAutomaticNotes(owner)).map(item => item.id).sort()).toEqual([a.id,b.id].sort());
  await acknowledgeSavedNoteEdit(owner, savedNoteRevision(editedA));
  expect(await pendingAutomaticNotes(owner)).toEqual([{id: b.id, selected_date: b.selected_date, authorization: tokenB}]);
  expect(await setSavedNoteWatch(owner, a, false)).toBe(tokenA);
  expect(await hasNoteAuthorization(owner, tokenA)).toBe(false);
  expect(await hasNoteAuthorization(owner, tokenB)).toBe(true);
  await setSavedNoteWatch(owner, a, true);
  expect(await authorizeWatchedNote(owner, a)).not.toBe(tokenA);
});

it.each([true, false])('preserves an earlier single-note queue on upgrade (authorization column %s)', async hasColumn => {
  const a = await create(), b = await create();
  const revision = savedNoteRevision(a);
  const db = new (require('node:sqlite').DatabaseSync)(join(mockDirectory, 'journal-cloud-practice-edits.sqlite'));
  db.exec('CREATE TABLE watched_note (owner TEXT PRIMARY KEY,id TEXT,date TEXT,prior TEXT,candidate TEXT' +
    (hasColumn ? ',authorization TEXT)' : ')'));
  const values = [owner, a.id, a.selected_date, null, revision, ...(hasColumn ? ['previous-token'] : [])];
  db.prepare('INSERT INTO watched_note VALUES (' + values.map(() => '?').join(',') + ')').run(...values);
  db.close();
  await setSavedNoteWatch(owner, b, true);
  expect(await savedNoteEditStatus(owner, a)).toEqual({watched: true, queued: true, revision});
  expect(await hasNoteAuthorization(owner, 'previous-token')).toBe(hasColumn);
  expect(await savedNoteEditStatus(owner, b)).toEqual({watched: true, queued: false});
});

it('enrolls only future first saves and cancels their retries when the device preference is turned off', async () => {
  const data = {type: 'sermon', selected_date: '2026-11-29', content: 'qa'};
  const createNew = () => createLocalReflection(data, next => prepareNewSavedNote(owner, next));
  const older = await createNew();
  expect(await newNoteConsent(owner)).toBeUndefined();
  await replaceNewNoteConsent(owner, 'consent-1');
  expect(await newNoteConsent(owner)).toBe('consent-1');
  await updateLocalReflection(older, prepare);
  const fresh = await createNew();
  const revision = (await savedNoteEditStatus(owner, fresh)).revision;
  expect(revision).toBe(savedNoteRevision(fresh));
  const [pending] = await pendingAutomaticNotes(owner);
  expect(pending).toMatchObject({id: fresh.id, deviceConsent: 'consent-1'});
  expect(await replaceNewNoteConsent(owner, 'redundant-consent')).toBe('redundant-consent');
  expect(await newNoteConsent(owner)).toBe('consent-1');
  expect(await hasNoteAuthorization(owner, pending.authorization)).toBe(true);
  const edited = await updateLocalReflection(fresh, prepare);
  await acknowledgeSavedNoteEdit(owner, revision!);
  expect((await savedNoteEditStatus(owner, edited)).queued).toBe(true);
  await setSavedNoteWatch(owner, older, true);
  const manual = await authorizeWatchedNote(owner, older);
  expect(await replaceNewNoteConsent(owner)).toBe('consent-1');
  expect(await hasNoteAuthorization(owner, pending.authorization)).toBe(false);
  expect(await hasNoteAuthorization(owner, manual)).toBe(true);
  const later = await createNew();
  await replaceNewNoteConsent(owner, 'consent-2');
  await updateLocalReflection(later, prepare);
  expect(await pendingAutomaticNotes(owner)).toEqual([]);
});

it('keeps a new note out of cloud when the journal index write fails', async () => {
  await replaceNewNoteConsent(owner, 'practice-consent');
  const setItem = jest.mocked(AsyncStorage.setItem);
  const original = setItem.getMockImplementation()!;
  setItem.mockImplementationOnce(original).mockRejectedValueOnce(new Error('storage full'));
  await expect(createLocalReflection({type: 'sermon', selected_date: '2026-11-29', content: 'practice'},
    next => prepareNewSavedNote(owner, next))).rejects.toThrow('storage full');
  const [pending] = await pendingAutomaticNotes(owner);
  expect(await savedNoteEditStatus(owner, pending)).toEqual({watched: true, queued: false});
});
