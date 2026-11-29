// The rehearsal keeps one immutable encrypted snapshot per account. A single
// SQLite commit covers the ID, transport and entire archive, including photos.
export async function openEncryptedPracticeDatabase(name: 'journal-cloud-practice-upload.sqlite' | 'journal-cloud-practice-edits.sqlite') {
  const {open} = require('@op-engineering/op-sqlite') as typeof import('@op-engineering/op-sqlite');
  const {getOrCreateSpikeEncryptionKey} = require('../services/journalEncryptedStorageSpike') as typeof import('../services/journalEncryptedStorageSpike');
  const db = open({name, encryptionKey: await getOrCreateSpikeEncryptionKey()});
  try {
    if (!(await db.execute('PRAGMA cipher_version')).rows[0]?.cipher_version) {
      throw new Error('Encrypted practice upload queue unavailable.');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function openPracticeUploadQueue() {
  const db = await openEncryptedPracticeDatabase('journal-cloud-practice-upload.sqlite');
  try {
    await db.execute('CREATE TABLE IF NOT EXISTS pending (owner TEXT PRIMARY KEY NOT NULL, snapshotId TEXT NOT NULL, ciphertext TEXT NOT NULL, binary INTEGER NOT NULL CHECK (binary IN (0,1)))');
    const columns = (await db.execute('PRAGMA table_info(pending)')).rows;
    if (!columns.some(column => column.name === 'authorization')) {
      await db.execute('ALTER TABLE pending ADD COLUMN authorization TEXT');
    }
    if (!columns.some(column => column.name === 'editRevision')) {
      await db.execute('ALTER TABLE pending ADD COLUMN editRevision TEXT');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
