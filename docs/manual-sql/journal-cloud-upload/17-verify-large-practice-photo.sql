-- Run manually in the siFia Supabase SQL Editor. Read-only and safe to repeat.
-- Check the marked practice account after the first hosted large-photo upload.
WITH fixture AS (
  SELECT e.user_id, e.storage_limit_bytes
  FROM public.journal_cloud_entitlements e
  JOIN auth.users a ON a.id = e.user_id
  WHERE e.user_id = 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24'::uuid
    AND a.email = 'test@sifia.app'
    AND e.last_verified_at = timestamptz '2000-01-01 00:07:00+00'
), objects AS (
  SELECT o.name, o.metadata->>'size' AS stored_size
  FROM storage.objects o JOIN fixture f ON split_part(o.name, '/', 1) = f.user_id::text
  WHERE o.bucket_id = 'journal-cloud-signed-practice'
), reservations AS (
  SELECT r.user_id, r.snapshot_id, r.ciphertext_bytes
  FROM journal_cloud_private.snapshot_reservations r JOIN fixture f USING (user_id)
), uploads AS (
  SELECT u.user_id, u.snapshot_id
  FROM journal_cloud_private.snapshot_uploads u JOIN fixture f USING (user_id)
), matched AS (
  SELECT r.ciphertext_bytes FROM reservations r JOIN uploads USING (user_id, snapshot_id)
  JOIN objects o ON o.name = r.user_id::text || '/' || r.snapshot_id::text || '.bin'
    AND o.stored_size = r.ciphertext_bytes::text
)
SELECT
  (SELECT count(*) FROM objects) AS practice_files,
  (SELECT sum(ciphertext_bytes) FROM reservations) AS reserved_file_bytes,
  (SELECT count(*) FROM objects) = 4 AND (SELECT count(*) FROM reservations) = 4
    AND (SELECT count(*) FROM uploads) = 4 AND (SELECT count(*) FROM matched) = 4
    AND (SELECT count(*) FROM matched WHERE ciphertext_bytes = 1925127) = 1
    AND (SELECT sum(ciphertext_bytes) FROM matched) = 1930560
    AND EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts q JOIN fixture f USING (user_id)
      WHERE q.allocated_bytes = f.storage_limit_bytes - 2097152 + 1930560)
    AS large_photo_quota_verified;
