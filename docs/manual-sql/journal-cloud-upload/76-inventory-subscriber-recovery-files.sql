-- Operator inventory after Step 73. Export the complete result as CSV in the
-- manual SQL Editor workflow. The report contains private account and version
-- IDs, ciphertext sizes and digests. Keep the CSV with restricted operations data.
-- One summary row is present even when the subscriber bucket has no confirmed files.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '30s';

WITH inventory AS (
  SELECT v.user_id, v.snapshot_id, r.ciphertext_bytes,
    encode(u.encrypted_manifest_sha256,'hex') AS sha256,
    CASE
      WHEN d.snapshot_id IS NOT NULL OR a.deleted_at IS NOT NULL THEN 'excluded'
      WHEN o.bucket_id='journal-cloud-signed-practice' AND
        o.name=v.user_id::text || '/' || v.snapshot_id::text || '.bin' THEN 'excluded'
      WHEN a.id IS NOT NULL AND b.id='journal-cloud-backups' AND b.public IS FALSE
        AND o.name=v.user_id::text || '/' || v.snapshot_id::text || '.bin'
        AND o.metadata->>'size'=r.ciphertext_bytes::text AND r.ciphertext_bytes BETWEEN 1 AND 12582912
        AND octet_length(u.encrypted_manifest_sha256)=32 THEN 'confirmed'
      ELSE 'unresolved'
    END AS disposition
  FROM journal_cloud_private.verified_snapshot_objects v
  LEFT JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
  LEFT JOIN journal_cloud_private.snapshot_uploads u USING (user_id,snapshot_id)
  LEFT JOIN journal_cloud_private.removed_subscriber_versions d USING (user_id,snapshot_id)
  LEFT JOIN auth.users a ON a.id=v.user_id
  LEFT JOIN storage.objects o ON o.id=v.object_id
  LEFT JOIN storage.buckets b ON b.id=o.bucket_id
), report AS (
  SELECT 'summary' AS row_kind, NULL::text AS object_name, NULL::bigint AS ciphertext_bytes,
    NULL::text AS sha256, count(*) FILTER (WHERE disposition='confirmed') AS expected_files,
    count(*) FILTER (WHERE disposition='unresolved') AS unresolved_records
    FROM inventory
  UNION ALL
  SELECT 'file',user_id::text || '/' || snapshot_id::text || '.bin',ciphertext_bytes,sha256,NULL,NULL
    FROM inventory WHERE disposition='confirmed'
)
SELECT row_kind,object_name,ciphertext_bytes,sha256,expected_files,unresolved_records,
  statement_timestamp() AS inventory_at
FROM report ORDER BY (row_kind='summary') DESC,object_name;
COMMIT;
