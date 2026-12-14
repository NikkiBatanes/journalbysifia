-- Manual rollout after Step 71. Existing clients keep the same first-page RPC.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $baseline$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid =
      'public.journal_cloud_list_subscriber_backups(uuid,bytea,uuid)'::regprocedure)
      IS DISTINCT FROM 'c0328891252a544c5b8bf4a9608c8967'
    THEN RAISE EXCEPTION 'Subscriber history changed. Review the current definition before applying.'; END IF;
END;
$baseline$;

CREATE FUNCTION public.journal_cloud_page_subscriber_backups(p_owner uuid, p_fingerprint bytea, p_challenge uuid, p_before uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $page$
DECLARE
  versions jsonb;
  cursor_time timestamptz;
BEGIN
  IF journal_cloud_private.subscriber_backup_access(p_owner) NOT IN ('active','recovery_only')
    THEN RAISE insufficient_privilege; END IF;
  UPDATE journal_cloud_private.upload_devices d
    SET history_challenge = NULL, history_challenge_expires_at = NULL
    FROM journal_cloud_private.vaults v
    WHERE d.user_id = p_owner AND v.user_id = d.user_id AND d.key_fingerprint = p_fingerprint
      AND d.revoked_at IS NULL AND d.history_challenge = p_challenge AND d.history_challenge_expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  IF p_before IS NOT NULL THEN
    SELECT r.created_at INTO STRICT cursor_time FROM journal_cloud_private.snapshot_reservations r
      WHERE r.user_id = p_owner AND r.snapshot_id = p_before;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('snapshotId', h.snapshot_id, 'createdAt', h.created_at,
      'bytes', h.ciphertext_bytes) ORDER BY h.created_at DESC, h.snapshot_id DESC), '[]'::jsonb)
    INTO versions FROM (
      SELECT r.snapshot_id, r.created_at, r.ciphertext_bytes
        FROM journal_cloud_private.verified_snapshot_objects v
        JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
        JOIN storage.objects o ON o.id = v.object_id AND o.bucket_id = 'journal-cloud-backups'
          AND o.name = v.user_id::text || '/' || v.snapshot_id::text || '.bin'
          AND o.metadata->>'size' = r.ciphertext_bytes::text
        JOIN storage.buckets b ON b.id = o.bucket_id AND b.public IS FALSE
        WHERE v.user_id = p_owner AND r.ciphertext_bytes > 0
          AND (p_before IS NULL OR (r.created_at, r.snapshot_id) < (cursor_time, p_before))
        ORDER BY r.created_at DESC, r.snapshot_id DESC LIMIT 10
    ) h;
  RETURN versions;
END;
$page$;
REVOKE ALL ON FUNCTION public.journal_cloud_page_subscriber_backups(uuid,bytea,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_page_subscriber_backups(uuid,bytea,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.journal_cloud_list_subscriber_backups(p_owner uuid, p_fingerprint bytea, p_challenge uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT public.journal_cloud_page_subscriber_backups(p_owner, p_fingerprint, p_challenge, NULL) $$;
COMMIT;

SELECT has_function_privilege('service_role','public.journal_cloud_page_subscriber_backups(uuid,bytea,uuid,uuid)','EXECUTE')
   AND NOT has_function_privilege('anon','public.journal_cloud_page_subscriber_backups(uuid,bytea,uuid,uuid)','EXECUTE')
   AND NOT has_function_privilege('authenticated','public.journal_cloud_page_subscriber_backups(uuid,bytea,uuid,uuid)','EXECUTE')
   AS subscriber_history_pages_ready;
