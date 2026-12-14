import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openSubscriberUploadQueue, subscriberPartBytes} from '../journalSubscriberUploadQueue';

const mockDirectory = mkdtempSync(join(tmpdir(), 'subscriber-upload-'));
jest.mock('../journalEncryptedStorageSpike', () => ({getOrCreateSpikeEncryptionKey: async () => 'test-key'}));
jest.mock('@op-engineering/op-sqlite', () => ({
  open: ({name}: {name: string}) => {
    const db = new (require('node:sqlite').DatabaseSync)(require('node:path').join(mockDirectory, name));
    const execute = async (sql: string, args = []) => ({
      rows: sql === 'PRAGMA cipher_version' ? [{cipher_version: 'fixture'}] : db.prepare(sql).all(...args),
    });
    return {execute, close: () => db.close(), transaction: async (fn: (tx: {execute: typeof execute}) => Promise<void>) => {
      db.exec('BEGIN');
      try {
        await fn({execute});
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }};
  },
}));
afterAll(() => rmSync(mockDirectory, {recursive: true, force: true}));

it('keeps pre-upgrade archives first, preserves ciphertext across reopen and isolates each account queue', async () => {
  const legacy = new DatabaseSync(join(mockDirectory, 'journal-subscriber-uploads.sqlite'));
  legacy.exec('CREATE TABLE pending(scope TEXT PRIMARY KEY NOT NULL,snapshot TEXT NOT NULL,ciphertext TEXT NOT NULL)');
  legacy.prepare('INSERT INTO pending VALUES(?,?,?)').run('scope-a', 'old', 'AQID');
  legacy.prepare('INSERT INTO pending VALUES(?,?,?)').run('scope-b', 'old', 'BAUG');
  legacy.close();

  const queue = await openSubscriberUploadQueue();
  try {
    await queue.save('scope-a', 'second', 'BwgJ');
    await expect(queue.save('scope-a', 'old', 'replace')).rejects.toThrow();
  } finally {
    queue.close();
  }
  const reopened = await openSubscriberUploadQueue();
  try {
    expect(await reopened.count('scope-a')).toBe(2);
    expect(await reopened.count('scope-b')).toBe(1);
    expect(await reopened.count('unused-scope')).toBe(0);
    expect(await reopened.read('scope-a')).toEqual({snapshotId: 'old', ciphertext: 'AQID'});
    await reopened.remove('scope-a', 'old');
    expect(await reopened.count('scope-a')).toBe(1);
    expect(await reopened.read('scope-a')).toEqual({snapshotId: 'second', ciphertext: 'BwgJ'});
    expect(await reopened.read('scope-b')).toEqual({snapshotId: 'old', ciphertext: 'BAUG'});
  } finally {
    reopened.close();
  }
});

it('rolls back incomplete parts and reopens the exact completed encrypted archive', async () => {
  const data = Buffer.alloc(subscriberPartBytes + 5, 32);
  data[data.length - 1] = 98;
  const queue = await openSubscriberUploadQueue();
  try {
    await expect(queue.saveParts('parts', 'snapshot', data.length, async offset =>
      offset === 0 ? data.subarray(0, subscriberPartBytes).toString('base64') : '')).rejects.toThrow();
    expect(await queue.count('parts')).toBe(0);
    await queue.saveParts('parts', 'snapshot', data.length, async offset =>
      data.subarray(offset, offset + subscriberPartBytes).toString('base64'));
  } finally {
    queue.close();
  }
  const reopened = await openSubscriberUploadQueue();
  try {
    expect(await reopened.read('parts')).toEqual({snapshotId: 'snapshot', ciphertext: data.toString('base64')});
    await reopened.remove('parts', 'snapshot');
    expect(await reopened.read('parts')).toBeNull();
  } finally {
    reopened.close();
  }
});

it('commits each automatic revision once and keeps manual backups when consent is withdrawn', async () => {
  const queue = await openSubscriberUploadQueue();
  const scope = 'automatic-scope';
  const consent = 'first-consent';
  const encode = async () => 'AQID';
  try {
    await queue.enableAutomatic(scope, consent);
    await expect(queue.saveParts(scope, 'incomplete', 3, async () => '', {consent, revision: 'a'})).rejects.toThrow();
    expect((await queue.automaticState(scope))?.lastRevision).toBeNull();
    await queue.saveParts(scope, 'first', 3, encode, {consent, revision: 'a'});
    expect(await queue.read(scope)).toEqual({snapshotId: 'first', ciphertext: 'AQID', consent});
    await queue.remove(scope, 'first');
    await expect(queue.saveParts(scope, 'duplicate', 3, encode, {consent, revision: 'a'})).rejects.toThrow();
    await queue.save(scope, 'manual', 'AQID');
    await queue.saveParts(scope, 'second', 3, encode, {consent, revision: 'b'});
    await queue.disableAutomatic(scope);
    expect(await queue.automaticState(scope)).toBeNull();
    expect(await queue.count(scope)).toBe(1);
    expect(await queue.read(scope)).toEqual({snapshotId: 'manual', ciphertext: 'AQID'});
    await expect(queue.saveParts(scope, 'stale', 3, encode, {consent, revision: 'c'})).rejects.toThrow();
  } finally {
    queue.close();
  }
});
