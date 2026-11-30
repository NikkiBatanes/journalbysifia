// Keep the exact encrypted archive until the server confirms its ID and size.
export async function openSubscriberUploadQueue() {
  const {open} = require('@op-engineering/op-sqlite') as typeof import('@op-engineering/op-sqlite');
  const {getOrCreateSpikeEncryptionKey} = require('./journalEncryptedStorageSpike') as typeof import('./journalEncryptedStorageSpike');
  const db = open({name: 'journal-subscriber-uploads.sqlite', encryptionKey: await getOrCreateSpikeEncryptionKey()});
  try {
    if (!(await db.execute('PRAGMA cipher_version')).rows[0]?.cipher_version) throw new Error('Encrypted storage unavailable');
    await db.transaction(async tx => {
      await tx.execute(`CREATE TABLE IF NOT EXISTS queued_uploads (
        sequence INTEGER PRIMARY KEY, scope TEXT NOT NULL, snapshot TEXT NOT NULL,
        ciphertext TEXT NOT NULL, UNIQUE(scope, snapshot)
      )`);
      const legacy = await tx.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending'");
      if (legacy.rows.length) {
        await tx.execute('INSERT INTO queued_uploads(scope,snapshot,ciphertext) SELECT scope,snapshot,ciphertext FROM pending');
        await tx.execute('DROP TABLE pending');
      }
    });
    return {
      async read(scope: string) {
        const row = (await db.execute('SELECT snapshot, ciphertext FROM queued_uploads WHERE scope=? ORDER BY sequence LIMIT 1', [scope])).rows[0];
        if (!row) return null;
        if (typeof row.snapshot !== 'string' || typeof row.ciphertext !== 'string') throw new Error('Unreadable pending backup');
        return {snapshotId: row.snapshot, ciphertext: row.ciphertext};
      },
      async save(scope: string, snapshotId: string, ciphertext: string) {
        await db.execute('INSERT INTO queued_uploads(scope,snapshot,ciphertext) VALUES (?,?,?)', [scope, snapshotId, ciphertext]);
      },
      async remove(scope: string, snapshotId: string) {
        await db.execute('DELETE FROM queued_uploads WHERE scope=? AND snapshot=?', [scope, snapshotId]);
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
