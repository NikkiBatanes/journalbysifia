-- Run manually as postgres after the Pixel reports the stored byte count twice.
-- Read-only. Checks this QA account's private storage metadata and quota.
WITH qa AS (
  SELECT id FROM auth.users WHERE email = 'test@sifia.app'
), reservations AS (
  SELECT r.user_id, r.snapshot_id, r.ciphertext_bytes
  FROM journal_cloud_private.snapshot_reservations r JOIN qa ON qa.id = r.user_id
), files AS (
  SELECT o.name, o.metadata->>'size' AS file_bytes
  FROM storage.objects o JOIN qa ON split_part(o.name, '/', 1) = qa.id::text
  WHERE o.bucket_id = 'journal-cloud-signed-practice'
), counts AS (
  SELECT (SELECT count(*) FROM reservations) AS reservations,
         (SELECT count(*) FROM files) AS stored_files,
         (SELECT coalesce(sum(ciphertext_bytes), 0) FROM reservations) AS reserved_bytes
)
SELECT counts.*,
       reservations = 1 AND stored_files = 1 AND EXISTS (
         SELECT 1 FROM reservations r
         JOIN journal_cloud_private.snapshot_uploads u USING (user_id, snapshot_id)
         JOIN files f ON f.name = r.user_id::text || '/' || r.snapshot_id::text || '.bin'
                      AND f.file_bytes = r.ciphertext_bytes::text
         JOIN journal_cloud_private.quota_accounts q USING (user_id)
         JOIN public.journal_cloud_entitlements e USING (user_id)
         WHERE e.last_verified_at = timestamptz '2000-01-01 00:07:00+00'
           AND q.allocated_bytes = e.storage_limit_bytes - 16384 + r.ciphertext_bytes
       ) AS one_matching_file_and_reservation
FROM counts;
