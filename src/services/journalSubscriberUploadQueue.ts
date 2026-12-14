import {subscriberBackupLimit} from '../../supabase/functions/_shared/journalSubscriberTransferPart';

// Native range readers use the same size. Full parts have no base64 padding.
export const subscriberPartBytes = 192 * 1024;
export const subscriberSingleUploadLimit = 2 * 1024 * 1024;


function validatePart(encoded: unknown, bytes: number): asserts encoded is string {
  const padding = (3 - bytes % 3) % 3;
  if (typeof encoded !== 'string' || encoded.length !== 4 * Math.ceil(bytes / 3) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) ||
      encoded.indexOf('=') !== (padding ? encoded.length - padding : -1)) {
    throw new Error('Unreadable pending backup part');
  }
}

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
      const columns = (await tx.execute('PRAGMA table_info(queued_uploads)')).rows;
      if (!columns.some(column => column.name === 'quota_blocked')) {
        await tx.execute('ALTER TABLE queued_uploads ADD COLUMN quota_blocked INTEGER NOT NULL DEFAULT 0');
      }
      await tx.execute(`CREATE TABLE IF NOT EXISTS queued_upload_parts (
        scope TEXT NOT NULL, snapshot TEXT NOT NULL, byte_offset INTEGER NOT NULL,
        total_bytes INTEGER NOT NULL, ciphertext TEXT NOT NULL,
        PRIMARY KEY(scope, snapshot, byte_offset)
      ) WITHOUT ROWID`);
      await tx.execute(`CREATE TABLE IF NOT EXISTS automatic_backup_state (
        scope TEXT PRIMARY KEY, consent TEXT NOT NULL, last_revision TEXT, pending_snapshot TEXT, issue TEXT
      )`);
      const legacy = await tx.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending'");
      if (legacy.rows.length) {
        await tx.execute('INSERT INTO queued_uploads(scope,snapshot,ciphertext) SELECT scope,snapshot,ciphertext FROM pending');
        await tx.execute('DROP TABLE pending');
      }
    });
    return {
      async automaticState(scope: string) {
        const row = (await db.execute('SELECT consent,last_revision,pending_snapshot,issue FROM automatic_backup_state WHERE scope=?', [scope])).rows[0];
        if (!row) return null;
        if (typeof row.consent !== 'string' || (row.last_revision !== null && typeof row.last_revision !== 'string') ||
            (row.pending_snapshot !== null && typeof row.pending_snapshot !== 'string')) throw new Error('Unreadable automatic backup setting');
        return {consent: row.consent, lastRevision: row.last_revision, pending: row.pending_snapshot, issue: row.issue === 'size' ? 'size' as const :
          row.issue === 'review' ? 'review' as const : null};
      },
      async setAutomaticIssue(scope: string, consent: string, issue: 'size' | 'review' | null) {
        await db.execute('UPDATE automatic_backup_state SET issue=? WHERE scope=? AND consent=? AND issue IS NOT ?', [issue, scope, consent, issue]);
      },
      async enableAutomatic(scope: string, consent: string) {
        await db.execute('INSERT INTO automatic_backup_state(scope, consent) VALUES (?,?)', [scope, consent]);
      },
      async disableAutomatic(scope: string) {
        await db.transaction(async tx => {
          const args = [scope, scope];
          await tx.execute('DELETE FROM queued_upload_parts WHERE scope=? AND snapshot=(SELECT pending_snapshot FROM automatic_backup_state WHERE scope=?)', args);
          await tx.execute('DELETE FROM queued_uploads WHERE scope=? AND snapshot=(SELECT pending_snapshot FROM automatic_backup_state WHERE scope=?)', args);
          await tx.execute('DELETE FROM automatic_backup_state WHERE scope=?', [scope]);
        });
      },
      async markQuotaBlocked(scope: string, snapshot: string) {
        await db.execute('UPDATE queued_uploads SET quota_blocked=1 WHERE scope=? AND snapshot=? AND quota_blocked=0', [scope, snapshot]);
      },
      async hasQuotaBlock(scope: string) {
        return Boolean((await db.execute('SELECT 1 FROM queued_uploads WHERE scope=? AND quota_blocked=1 LIMIT 1', [scope])).rows.length);
      },
      async count(scope: string) {
        const {rows} = await db.execute('SELECT COUNT(*) AS total FROM queued_uploads WHERE scope=?', [scope]);
        const total = rows[0]?.total;
        if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) throw new Error('Unreadable pending backup count');
        return total;
      },
      async read(scope: string, consent?: string) {
        const row = (await db.execute(`SELECT u.snapshot,u.ciphertext,a.consent FROM queued_uploads u
          LEFT JOIN automatic_backup_state a ON a.scope=u.scope AND a.pending_snapshot=u.snapshot
          WHERE u.scope=? AND (? IS NULL OR a.consent=?) ORDER BY u.sequence LIMIT 1`, [scope, consent ?? null, consent ?? null])).rows[0];
        if (!row) return null;
        if (typeof row.snapshot !== 'string' || typeof row.ciphertext !== 'string') throw new Error('Unreadable pending backup');
        if (row.ciphertext) return {snapshotId: row.snapshot, ciphertext: row.ciphertext};
        const {rows} = await db.execute(
          'SELECT byte_offset,total_bytes,ciphertext FROM queued_upload_parts WHERE scope=? AND snapshot=? ORDER BY byte_offset',
          [scope, row.snapshot]);
        const total = rows[0]?.total_bytes;
        if (typeof total !== 'number' || !Number.isSafeInteger(total) || total <= 0 ||
            total > subscriberBackupLimit || rows.length !== Math.ceil(total / subscriberPartBytes)) {
          throw new Error('Incomplete pending backup');
        }
        const parts = rows.map((part, index) => {
          const offset = index * subscriberPartBytes;
          if (part.byte_offset !== offset || part.total_bytes !== total) throw new Error('Incomplete pending backup');
          validatePart(part.ciphertext, Math.min(subscriberPartBytes, total - offset));
          return part.ciphertext;
        });
        return {snapshotId: row.snapshot, ciphertext: parts.join(''), ...(typeof row.consent === 'string' ? {consent: row.consent} : {})};
      },
      async save(scope: string, snapshotId: string, ciphertext: string) {
        await db.execute('INSERT INTO queued_uploads(scope,snapshot,ciphertext) VALUES (?,?,?)', [scope, snapshotId, ciphertext]);
      },
      async saveParts(scope: string, snapshotId: string, total: number, readPart: (offset: number) => Promise<string>,
        automatic?: {consent: string; revision: string}) {
        if (!Number.isSafeInteger(total) || total < 1 || total > subscriberBackupLimit) throw new Error('Invalid backup size');
        await db.transaction(async tx => {
          if (automatic) {
            const {rows} = await tx.execute('SELECT 1 FROM automatic_backup_state WHERE scope=? AND consent=? AND pending_snapshot IS NULL AND last_revision IS NOT ?',
              [scope, automatic.consent, automatic.revision]);
            if (!rows.length) throw new Error('Automatic backup setting or revision changed');
            await tx.execute('UPDATE automatic_backup_state SET last_revision=?, pending_snapshot=?, issue=NULL WHERE scope=?',
              [automatic.revision, snapshotId, scope]);
          }
          await tx.execute("INSERT INTO queued_uploads(scope,snapshot,ciphertext) VALUES (?,?,'')", [scope, snapshotId]);
          for (let offset = 0; offset < total; offset += subscriberPartBytes) {
            const encoded = await readPart(offset);
            validatePart(encoded, Math.min(subscriberPartBytes, total - offset));
            await tx.execute('INSERT INTO queued_upload_parts(scope,snapshot,byte_offset,total_bytes,ciphertext) VALUES (?,?,?,?,?)',
              [scope, snapshotId, offset, total, encoded]);
          }
        });
      },
      async remove(scope: string, snapshotId: string) {
        await db.transaction(async tx => {
          await tx.execute('UPDATE automatic_backup_state SET pending_snapshot=NULL WHERE scope=? AND pending_snapshot=?', [scope, snapshotId]);
          await tx.execute('DELETE FROM queued_upload_parts WHERE scope=? AND snapshot=?', [scope, snapshotId]);
          await tx.execute('DELETE FROM queued_uploads WHERE scope=? AND snapshot=?', [scope, snapshotId]);
        });
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
