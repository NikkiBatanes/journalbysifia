import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openSubscriberUploadQueue} from '../journalSubscriberUploadQueue';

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
    expect(await reopened.read('scope-a')).toEqual({snapshotId: 'old', ciphertext: 'AQID'});
    await reopened.remove('scope-a', 'old');
    expect(await reopened.read('scope-a')).toEqual({snapshotId: 'second', ciphertext: 'BwgJ'});
    expect(await reopened.read('scope-b')).toEqual({snapshotId: 'old', ciphertext: 'BAUG'});
  } finally {
    reopened.close();
  }
});
