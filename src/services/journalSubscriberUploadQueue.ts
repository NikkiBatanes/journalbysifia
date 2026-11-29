// Keep the exact encrypted archive until the server confirms its ID and size.
// The primary key also prevents a second caller from replacing a pending upload.
export async function openSubscriberUploadQueue() {
  const {open} = require('@op-engineering/op-sqlite') as typeof import('@op-engineering/op-sqlite');
  const {getOrCreateSpikeEncryptionKey} = require('./journalEncryptedStorageSpike') as typeof import('./journalEncryptedStorageSpike');
  const db = open({name: 'journal-subscriber-uploads.sqlite', encryptionKey: await getOrCreateSpikeEncryptionKey()});
  try {
    if (!(await db.execute('PRAGMA cipher_version')).rows[0]?.cipher_version) throw new Error('Encrypted storage unavailable');
    await db.execute('CREATE TABLE IF NOT EXISTS pending (scope TEXT PRIMARY KEY NOT NULL, snapshot TEXT NOT NULL, ciphertext TEXT NOT NULL)');
    return {
      async read(scope: string) {
        const row = (await db.execute('SELECT snapshot, ciphertext FROM pending WHERE scope=?', [scope])).rows[0];
        if (!row) return null;
        if (typeof row.snapshot !== 'string' || typeof row.ciphertext !== 'string') throw new Error('Unreadable pending backup');
        return {snapshotId: row.snapshot, ciphertext: row.ciphertext};
      },
      async save(scope: string, snapshotId: string, ciphertext: string) {
        await db.execute('INSERT INTO pending(scope,snapshot,ciphertext) VALUES (?,?,?)', [scope, snapshotId, ciphertext]);
      },
      async remove(scope: string, snapshotId: string) {
        await db.execute('DELETE FROM pending WHERE scope=? AND snapshot=?', [scope, snapshotId]);
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
