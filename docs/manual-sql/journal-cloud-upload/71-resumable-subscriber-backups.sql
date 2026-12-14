-- Apply manually before deploying the updated subscriber upload and history workers.
-- Existing snapshots retain their object path, reservation, digest and owner.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $bucket$
BEGIN
  UPDATE storage.buckets SET file_size_limit = 12582912
    WHERE id = 'journal-cloud-backups' AND name = id AND public IS FALSE
      AND file_size_limit IN (2097152,12582912)
      AND allowed_mime_types = ARRAY['application/octet-stream']::text[];
  IF NOT FOUND THEN RAISE EXCEPTION 'Review subscriber backup bucket settings'; END IF;
END;
$bucket$;

ALTER TABLE journal_cloud_private.snapshot_uploads ADD COLUMN IF NOT EXISTS resumable_path text;

CREATE OR REPLACE FUNCTION public.journal_cloud_reserve_subscriber_backup(p_owner uuid, p_fingerprint bytea,
  p_challenge uuid, p_snapshot uuid, p_bytes bigint, p_manifest_sha256 bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $reserve$
DECLARE
  deadline timestamptz;
BEGIN
  IF p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 12582912 OR p_snapshot IS NULL
      OR octet_length(p_manifest_sha256) IS DISTINCT FROM 32 THEN
    RAISE invalid_parameter_value;
  END IF;
  SELECT d.subscriber_upload_deadline INTO deadline FROM journal_cloud_private.upload_devices d
    JOIN journal_cloud_private.vaults v USING (user_id)
    WHERE d.user_id = p_owner AND d.key_fingerprint = p_fingerprint AND d.revoked_at IS NULL
      AND d.subscriber_upload_challenge = p_challenge
    FOR UPDATE OF d FOR SHARE OF v;
  IF NOT FOUND OR deadline IS NULL OR deadline <= clock_timestamp() THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.journal_cloud_entitlements WHERE user_id = p_owner FOR SHARE;
  IF journal_cloud_private.subscriber_backup_access(p_owner) IS DISTINCT FROM 'active' THEN
    RAISE insufficient_privilege;
  END IF;
  -- Reuses the serialized quota accounting and immutable ID/device/digest binding.
  PERFORM journal_cloud_private.prepare_snapshot_for_owner(p_owner,p_fingerprint,p_snapshot,p_bytes,p_manifest_sha256);
  IF deadline <= clock_timestamp() THEN RAISE insufficient_privilege; END IF;
  UPDATE journal_cloud_private.upload_devices SET subscriber_upload_challenge = NULL, subscriber_upload_deadline = NULL
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint;
  RETURN p_snapshot;
END;
$reserve$;

CREATE OR REPLACE FUNCTION public.journal_cloud_confirm_subscriber_upload(
  p_owner uuid, p_fingerprint bytea, p_snapshot uuid, p_verified_bytes bigint, p_verified_sha256 bytea
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $confirm$
DECLARE
  stored_id uuid;
  recorded_id uuid;
BEGIN
  PERFORM 1 FROM journal_cloud_private.upload_devices d JOIN journal_cloud_private.vaults v USING (user_id)
    WHERE d.user_id = p_owner AND d.key_fingerprint = p_fingerprint AND d.revoked_at IS NULL
    FOR SHARE OF d, v;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.journal_cloud_entitlements WHERE user_id = p_owner FOR SHARE;
  IF journal_cloud_private.subscriber_backup_access(p_owner) IS DISTINCT FROM 'active' THEN
    RAISE insufficient_privilege;
  END IF;

  SELECT o.id INTO stored_id FROM journal_cloud_private.snapshot_uploads u
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
    JOIN storage.objects o ON o.bucket_id = 'journal-cloud-backups'
      AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
    JOIN storage.buckets b ON b.id = o.bucket_id AND b.public IS FALSE
    WHERE u.user_id = p_owner AND u.snapshot_id = p_snapshot AND u.key_fingerprint = p_fingerprint
      AND r.ciphertext_bytes = p_verified_bytes AND p_verified_bytes BETWEEN 1 AND 12582912
      AND u.encrypted_manifest_sha256 = p_verified_sha256 AND o.metadata->>'size' = p_verified_bytes::text
    FOR SHARE OF u, r, o, b;
  IF NOT FOUND THEN RAISE invalid_parameter_value; END IF;
  INSERT INTO journal_cloud_private.verified_snapshot_objects (user_id,snapshot_id,object_id)
    VALUES (p_owner,p_snapshot,stored_id) ON CONFLICT (user_id,snapshot_id) DO NOTHING;
  SELECT object_id INTO STRICT recorded_id FROM journal_cloud_private.verified_snapshot_objects
    WHERE user_id = p_owner AND snapshot_id = p_snapshot;
  IF recorded_id IS DISTINCT FROM stored_id THEN RAISE invalid_parameter_value; END IF;
  RETURN p_snapshot;
END;
$confirm$;

CREATE OR REPLACE FUNCTION public.journal_cloud_authorize_subscriber_download(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid, p_snapshot uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $authorize$
DECLARE
  metadata jsonb;
BEGIN
  -- History and download share a single-use read challenge. The service checks
  -- distinct signatures for listing history and downloading an individual file.
  UPDATE journal_cloud_private.upload_devices d
    SET history_challenge = NULL, history_challenge_expires_at = NULL
    FROM journal_cloud_private.vaults v
    WHERE d.user_id = p_owner AND v.user_id = d.user_id AND d.key_fingerprint = p_fingerprint
      AND d.revoked_at IS NULL AND d.history_challenge = p_challenge AND d.history_challenge_expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.journal_cloud_entitlements WHERE user_id = p_owner FOR SHARE;
  IF NOT coalesce(journal_cloud_private.subscriber_backup_access(p_owner) IN ('active','recovery_only'), false) THEN
    RAISE insufficient_privilege;
  END IF;

  SELECT jsonb_build_object('bytes', r.ciphertext_bytes, 'sha256', encode(u.encrypted_manifest_sha256, 'hex'))
    INTO metadata FROM journal_cloud_private.snapshot_uploads u
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
    JOIN journal_cloud_private.verified_snapshot_objects verified USING (user_id,snapshot_id)
    JOIN storage.objects o ON o.id = verified.object_id AND o.bucket_id = 'journal-cloud-backups'
      AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
      AND o.metadata->>'size' = r.ciphertext_bytes::text
    JOIN storage.buckets b ON b.id = o.bucket_id AND b.public IS FALSE
    WHERE u.user_id = p_owner AND u.snapshot_id = p_snapshot AND r.ciphertext_bytes BETWEEN 1 AND 12582912;
  RETURN metadata;
END;
$authorize$;

-- Consume the signed operation's fresh device challenge and bind its resumable
-- session to the same immutable reservation that enforces the subscriber quota.
CREATE OR REPLACE FUNCTION public.journal_cloud_resume_subscriber_backup(p_owner uuid, p_fingerprint bytea,
  p_challenge uuid, p_snapshot uuid, p_bytes bigint, p_manifest_sha256 bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $resume$
DECLARE state jsonb;
BEGIN
  PERFORM public.journal_cloud_reserve_subscriber_backup(p_owner,p_fingerprint,p_challenge,p_snapshot,p_bytes,p_manifest_sha256);
  SELECT jsonb_build_object('path',u.resumable_path,'objectPresent',EXISTS (
    SELECT FROM storage.objects o WHERE o.bucket_id = 'journal-cloud-backups'
    AND o.name = p_owner::text || '/' || p_snapshot::text || '.bin'))
    INTO STRICT state FROM journal_cloud_private.snapshot_uploads u
    WHERE u.user_id=p_owner AND u.snapshot_id=p_snapshot AND u.key_fingerprint=p_fingerprint;
  RETURN state;
END;
$resume$;

-- Only the worker supplies these paths. Compare-and-swap keeps concurrent
-- attempts on the winning Storage session when a previous session expires.
CREATE OR REPLACE FUNCTION public.journal_cloud_save_subscriber_upload_path(p_owner uuid, p_snapshot uuid,
  p_fingerprint bytea, p_previous text, p_new text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $path$
BEGIN
  IF p_new IS NULL OR length(p_new) > 2048 OR p_new NOT LIKE '/storage/v1/upload/resumable/%' THEN
    RAISE invalid_parameter_value;
  END IF;
  UPDATE journal_cloud_private.snapshot_uploads u SET resumable_path=p_new
    WHERE u.user_id=p_owner AND u.snapshot_id=p_snapshot AND u.key_fingerprint=p_fingerprint
      AND u.resumable_path IS NOT DISTINCT FROM p_previous
      AND EXISTS (SELECT FROM journal_cloud_private.upload_devices d WHERE d.user_id=u.user_id
        AND d.key_fingerprint=u.key_fingerprint AND d.revoked_at IS NULL)
      AND journal_cloud_private.subscriber_backup_access(p_owner) = 'active';
  RETURN FOUND;
END;
$path$;

REVOKE ALL ON FUNCTION public.journal_cloud_resume_subscriber_backup(uuid,bytea,uuid,uuid,bigint,bytea),
  public.journal_cloud_save_subscriber_upload_path(uuid,uuid,bytea,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_resume_subscriber_backup(uuid,bytea,uuid,uuid,bigint,bytea),
  public.journal_cloud_save_subscriber_upload_path(uuid,uuid,bytea,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
