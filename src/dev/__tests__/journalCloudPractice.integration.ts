// Run with JOURNAL_CLOUD_PRACTICE_HOST pointing to the compiled host fixture.
import {execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {applyTransferredFixture} from '../journalArchiveTransferProbe';
import {openRestoreSession} from '../journalRestoreDatabase';
import {connect} from './restoreTestDatabase';

jest.mock('../../native/NativeJournalArchiveCrypto', () => ({}));
jest.mock('../../services/journalEncryptedStorageSpike', () => ({}));
jest.mock('uuid', () => ({v4: jest.requireActual('node:crypto').randomUUID}));
jest.mock('@op-engineering/op-sqlite', () => ({}));

it('recovers the original photo after a different vault fails to open the download', () => {
  const binary = process.env.JOURNAL_CLOUD_PRACTICE_HOST;
  if (!binary) throw new Error('Set JOURNAL_CLOUD_PRACTICE_HOST to the compiled host fixture.');
  const scratch = mkdtempSync(join(tmpdir(), 'journal-vault-photo-'));
  try {
    execFileSync(binary, ['vault-photo', scratch], {stdio: 'pipe'});
    expect(readdirSync(join(scratch, 'sender'))).toEqual([]);
    expect(readdirSync(join(scratch, 'receiver'))).toEqual([]);
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
});

it.each([false, true])('reopens the original journal entry with photo=%s', async hasPhoto => {
  const binary = process.env.JOURNAL_CLOUD_PRACTICE_HOST;
  if (!binary) throw new Error('Compile scripts/test-journal-cloud-practice.cpp and set JOURNAL_CLOUD_PRACTICE_HOST.');
  const code = randomBytes(16).toString('hex');
  const scratch = mkdtempSync(join(tmpdir(), 'journal-cloud-sender-'));
  let source: {entry: string; ciphertext: string};
  try {
    source = JSON.parse(execFileSync(binary, hasPhoto ? ['prepare', scratch] : ['prepare'], {input: code + '\n', encoding: 'utf8'}));
    expect(readdirSync(scratch)).toEqual([]);
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
  const recover = (key: string, encoded: string) => execFileSync(binary, ['recover'], {
    input: key + '\n' + encoded + '\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
  const ciphertext = Buffer.from(source.ciphertext, 'base64');
  expect(ciphertext.subarray(0, 8).toString()).toBe('JSNAP001');
  expect(ciphertext.includes(source.entry)).toBe(false);
  expect(ciphertext.includes(code)).toBe(false);
  expect(() => recover(randomBytes(16).toString('hex'), source.ciphertext)).toThrow();
  expect(() => recover(code, ciphertext.subarray(0, -1).toString('base64'))).toThrow();
  expect(() => recover(code, Buffer.concat([ciphertext, Buffer.from([1])]).toString('base64'))).toThrow();
  const damaged = Buffer.from(ciphertext);
  damaged[100] ^= 1;
  expect(() => recover(code, damaged.toString('base64'))).toThrow();

  const dir = mkdtempSync(join(tmpdir(), 'journal-cloud-reopen-'));
  const file = join(dir, 'destination.sqlite');
  try {
    const db = connect(file);
    try {
      await applyTransferredFixture(await openRestoreSession(db), recover(code, source.ciphertext));
    } finally {
      db.close();
    }
    const reopened = connect(file);
    try {
      const reader = await openRestoreSession(reopened);
      const record = JSON.parse((await reader.read('journal_local:todo:2026-11-19:fixture'))!);
      expect(record.content).toBe('synthetic-' + source.entry);
      if (hasPhoto) {
        const uri = record.metadata.journalBlocks[0].uri;
        expect(uri).toMatch(/^data:image\/png;base64,/);
        const recovered = Buffer.from(uri.split(',')[1], 'base64');
        expect(createHash('sha256').update(recovered).digest('hex')).toBe('2761c10bfda1b80b82c2200d6791c35f6936e79bd89efa40fdddb0772af0d174');
      }
      expect(JSON.parse((await reader.read('journal_local_index:todo:2026-11-19'))!)).toEqual([record.id]);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
