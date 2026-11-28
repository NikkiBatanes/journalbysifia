-- Run manually in the existing siFia Supabase SQL Editor after Step 15.
-- Raises the existing private practice bucket limit to 2 MiB. Adjusts the
-- synthetic quota baseline only for the marked QA user and retains its three
-- stored backups. The two service-only lookups accept the new rehearsal size.
-- Opens a 15-minute window for this QA user. Rerunnable until a new upload.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM (VALUES
      ('public.journal_cloud_authorize_practice_download(uuid,bytea,uuid,uuid)'::regprocedure, '1b52574f1b637e89738ca6b47c7e5dbe', '82180171abee8ab9666b4680a57331d7'),
      ('public.journal_cloud_list_practice_backups(uuid,bytea,uuid)'::regprocedure, '8cf91ef6303a58433a7f70b8c9c37628', '23ae3ad6c131c5cf8f8308437e992f0e')
    ) expected(id, old_hash, new_hash)
    JOIN pg_catalog.pg_proc p ON p.oid = expected.id
    WHERE md5(p.prosrc) NOT IN (expected.old_hash,expected.new_hash)
      OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
      OR NOT coalesce('search_path=""'=ANY(p.proconfig),false)
      OR has_function_privilege('anon',p.oid,'EXECUTE')
      OR has_function_privilege('authenticated',p.oid,'EXECUTE')
      OR NOT has_function_privilege('service_role',p.oid,'EXECUTE'))
    THEN RAISE EXCEPTION 'Unexpected practice download or history function'; END IF;
END;
$guard$;

CREATE OR REPLACE FUNCTION public.journal_cloud_authorize_practice_download(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid, p_snapshot uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $authorize$
DECLARE
  challenge_deadline timestamptz;
  access_deadline timestamptz;
  result jsonb;
BEGIN
  -- The Edge handler must verify a download-specific signature and derive
  -- p_owner from the authenticated session before calling this function.
  SELECT d.prepare_challenge_expires_at INTO challenge_deadline
    FROM journal_cloud_private.upload_devices d
    WHERE d.user_id = p_owner AND d.key_fingerprint = p_fingerprint
      AND d.revoked_at IS NULL AND d.prepare_challenge = p_challenge FOR UPDATE;
  IF NOT FOUND OR challenge_deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'Practice download unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT e.expires_at INTO access_deadline
    FROM public.journal_cloud_entitlements e JOIN auth.users a ON a.id = e.user_id
    WHERE e.user_id = p_owner AND a.email = 'test@sifia.app' AND a.email_confirmed_at IS NOT NULL
      AND e.state = 'active' AND e.source_environment = 'PRODUCTION' AND e.source_provider = 'revenuecat'
      AND e.last_verified_at = timestamptz '2000-01-01 00:07:00+00'
      AND e.expires_at > clock_timestamp() FOR SHARE OF e;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Practice download unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object('bytes', r.ciphertext_bytes, 'sha256', encode(u.encrypted_manifest_sha256, 'hex'))
    INTO result FROM journal_cloud_private.snapshot_uploads u
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
    JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
      AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
      AND o.metadata->>'size' = r.ciphertext_bytes::text
    WHERE u.user_id = p_owner AND u.snapshot_id = p_snapshot AND r.ciphertext_bytes BETWEEN 1 AND 2097152;
  IF NOT FOUND OR least(access_deadline, challenge_deadline) <= clock_timestamp() THEN
    RAISE EXCEPTION 'Practice download unavailable' USING ERRCODE = '42501';
  END IF;
  UPDATE journal_cloud_private.upload_devices
    SET prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint;
  RETURN result;
END;
$authorize$;

CREATE OR REPLACE FUNCTION public.journal_cloud_list_practice_backups(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $list$
DECLARE
  versions jsonb;
BEGIN
  -- Authorize the enrolled device and consume its signed challenge before exposing even dates or sizes.
  PERFORM public.journal_cloud_authorize_latest_practice_download(p_owner,p_fingerprint,p_challenge);
  SELECT jsonb_agg(jsonb_build_object('snapshotId',v.snapshot_id,'createdAt',v.created_at,'bytes',v.ciphertext_bytes)
           ORDER BY v.created_at DESC, v.snapshot_id DESC) INTO versions
    FROM (
      SELECT u.snapshot_id, o.created_at, r.ciphertext_bytes
        FROM journal_cloud_private.snapshot_uploads u
        JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
        JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
          AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
          AND o.metadata->>'size' = r.ciphertext_bytes::text
        WHERE u.user_id = p_owner AND o.created_at IS NOT NULL AND r.ciphertext_bytes BETWEEN 1 AND 2097152
        ORDER BY o.created_at DESC, u.snapshot_id DESC LIMIT 10
    ) v;
  RETURN coalesce(versions,'[]'::jsonb);
END;
$list$;

DO $window$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  sender constant bytea := decode('2f4bc351fb425ccf83469b295959ce1b004945140e05356c536cba6faa5d99ef','hex');
  receiver constant bytea := decode('5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941','hex');
  bucket CONSTANT text := 'journal-cloud-signed-practice';
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_policies p
      JOIN (VALUES
        ('objects', 'journal_signed_practice_objects', 'bucket_id'),
        ('buckets', 'journal_signed_practice_bucket', 'id')
      ) expected(tbl, policy, col)
        ON p.tablename = expected.tbl AND p.policyname = expected.policy
      WHERE p.schemaname = 'storage' AND p.permissive = 'RESTRICTIVE' AND p.cmd = 'ALL'
        AND p.roles @> ARRAY['anon','authenticated']::name[] AND cardinality(p.roles) = 2
        AND p.qual = format('(%I IS DISTINCT FROM %L::text)', expected.col, bucket)
        AND p.with_check = p.qual) <> 2 THEN
    RAISE EXCEPTION 'Bucket access policies differ from the signed upload rehearsal';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_class WHERE oid IN
      ('storage.objects'::regclass,'storage.buckets'::regclass) AND relrowsecurity) <> 2 THEN
    RAISE EXCEPTION 'Expected Storage row security'; END IF;
  PERFORM 1 FROM auth.users WHERE id = qa AND email = 'test@sifia.app' AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the confirmed practice account'; END IF;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,'journal_cloud_private.upload_devices'::regclass,
                  'journal_cloud_private.quota_accounts'::regclass))
    OR (SELECT count(*) FROM journal_cloud_private.upload_devices WHERE user_id = qa) <> 2
    OR (SELECT count(*) FROM journal_cloud_private.upload_devices WHERE user_id = qa AND revoked_at IS NULL
        AND key_fingerprint IN (sender,receiver)) <> 2
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa) <> 3 THEN
    RAISE EXCEPTION 'Billing, devices or reservations differ from the three-version practice setup';
  END IF;
  -- An interrupted acknowledgement followed by a retry must leave exactly
  -- three files, each bound to one reservation and counted once in quota.
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'journal-cloud-signed-practice'
      AND split_part(name,'/',1) = qa::text) <> 3
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_uploads WHERE user_id = qa) <> 3
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_uploads u
      JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
      JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
        AND o.name = qa::text || '/' || u.snapshot_id::text || '.bin'
        AND o.metadata->>'size' = r.ciphertext_bytes::text
      WHERE u.user_id = qa) <> 3
    OR (SELECT sum(ciphertext_bytes) FROM journal_cloud_private.snapshot_reservations
      WHERE user_id = qa) IS DISTINCT FROM 5433::numeric
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts q
      JOIN public.journal_cloud_entitlements e USING (user_id)
      WHERE q.user_id = qa AND q.allocated_bytes IN (e.storage_limit_bytes - 16384 + 5433, e.storage_limit_bytes - 2097152 + 5433))
    OR NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'journal-cloud-signed-practice' AND public IS FALSE)
    THEN RAISE EXCEPTION 'Practice files, reservations or allocated quota differ from the expected retry result'; END IF;
  UPDATE storage.buckets SET file_size_limit = 2097152
    WHERE id = bucket AND name = bucket AND public IS FALSE AND file_size_limit IN (16384,2097152)
      AND allowed_mime_types = ARRAY['application/octet-stream']::text[];
  IF NOT FOUND THEN RAISE EXCEPTION 'Unexpected practice bucket configuration'; END IF;
  UPDATE journal_cloud_private.quota_accounts q
    SET allocated_bytes = e.storage_limit_bytes - 2097152 + 5433
    FROM public.journal_cloud_entitlements e
    WHERE q.user_id = qa AND e.user_id = qa AND e.storage_limit_bytes >= 2097152
      AND q.allocated_bytes IN (e.storage_limit_bytes - 16384 + 5433,e.storage_limit_bytes - 2097152 + 5433);
  IF NOT FOUND THEN RAISE EXCEPTION 'Unexpected practice quota baseline'; END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '15 minutes'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing marked practice entitlement'; END IF;
END;
$window$;

COMMIT;
SELECT true AS large_photo_practice_ready, 2097152 AS max_practice_file_bytes;
