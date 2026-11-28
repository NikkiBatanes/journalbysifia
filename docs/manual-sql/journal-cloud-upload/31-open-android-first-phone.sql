-- Run the whole file manually in the siFia Supabase SQL Editor as postgres.
-- Enable a separate Android first-phone rehearsal without changing the iPhone vault.
-- Extends only the two practice read functions and grants the confirmed Android
-- QA login one hour of eligibility. On a retry, only its own marked window is renewed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $guard$
DECLARE rpc regprocedure := 'public.journal_cloud_authorize_first_phone_download(uuid,bytea,uuid,uuid)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected practice function permissions';
  END IF;
END;
$guard$;

CREATE OR REPLACE FUNCTION public.journal_cloud_authorize_first_phone_download(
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
    WHERE e.user_id = p_owner AND a.email_confirmed_at IS NOT NULL
      AND e.state = 'active' AND e.source_environment = 'PRODUCTION' AND e.source_provider = 'revenuecat'
      AND (a.email, e.last_verified_at) IN (
        ('journal-first-device-qa-26@example.org', timestamptz '2000-01-01 00:27:00+00'),
        ('journal-first-android-qa-31@example.org', timestamptz '2000-01-01 00:31:00+00'))
      AND e.expires_at > clock_timestamp()
      AND EXISTS (SELECT 1 FROM journal_cloud_private.vaults v
        WHERE v.user_id = p_owner AND v.first_device = p_fingerprint)
    FOR SHARE OF e;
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

DO $guard$
DECLARE rpc regprocedure := 'public.journal_cloud_list_first_phone_backups(uuid,bytea,uuid)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected practice function permissions';
  END IF;
END;
$guard$;

CREATE OR REPLACE FUNCTION public.journal_cloud_list_first_phone_backups(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $list$
DECLARE
  deadline timestamptz;
  versions jsonb;
BEGIN
  -- The server verifies the history signature and supplies the authenticated owner.
  SELECT e.expires_at INTO deadline
    FROM public.journal_cloud_entitlements e JOIN auth.users a ON a.id = e.user_id
    WHERE e.user_id = p_owner
      AND a.email_confirmed_at IS NOT NULL AND e.state = 'active' AND e.source_environment = 'PRODUCTION'
      AND e.source_provider = 'revenuecat' AND (a.email, e.last_verified_at) IN (
        ('journal-first-device-qa-26@example.org', timestamptz '2000-01-01 00:27:00+00'),
        ('journal-first-android-qa-31@example.org', timestamptz '2000-01-01 00:31:00+00'))
      AND e.expires_at > clock_timestamp()
    FOR SHARE OF e;
  IF NOT FOUND THEN RAISE EXCEPTION 'History unavailable' USING ERRCODE = '42501'; END IF;

  UPDATE journal_cloud_private.upload_devices d
    SET prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    FROM journal_cloud_private.vaults v
    WHERE v.user_id = p_owner AND v.first_device = p_fingerprint
      AND d.user_id = v.user_id AND d.key_fingerprint = v.first_device AND d.revoked_at IS NULL
      AND d.prepare_challenge = p_challenge AND d.prepare_challenge_expires_at > clock_timestamp();
  IF NOT FOUND OR deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'History unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('snapshotId', h.snapshot_id, 'createdAt', h.created_at,
      'bytes', h.ciphertext_bytes) ORDER BY h.created_at DESC, h.snapshot_id DESC), '[]'::jsonb)
    INTO versions FROM (
      SELECT r.snapshot_id, r.created_at, r.ciphertext_bytes
        FROM journal_cloud_private.verified_snapshot_objects v
        JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
        JOIN storage.objects o ON o.id = v.object_id AND o.bucket_id = 'journal-cloud-signed-practice'
          AND o.name = v.user_id::text || '/' || v.snapshot_id::text || '.bin'
          AND o.metadata->>'size' = r.ciphertext_bytes::text
        WHERE v.user_id = p_owner AND r.ciphertext_bytes BETWEEN 1 AND 2097152
        ORDER BY r.created_at DESC, r.snapshot_id DESC LIMIT 10
    ) h;
  RETURN versions;
END;
$list$;

DO $window$
DECLARE
  qa uuid;
  marker constant timestamptz := '2000-01-01 00:31:00+00';
BEGIN
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'journal-first-android-qa-31@example.org'
    AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.journal_cloud_entitlements'::regclass
        AND NOT tgisinternal AND tgenabled <> 'D')
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa) THEN
    RAISE EXCEPTION 'Unexpected billing source or custom trigger';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = qa) AND (
    EXISTS (SELECT 1 FROM journal_cloud_private.vaults WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa)) THEN
    RAISE EXCEPTION 'Expected an unused Android rehearsal account';
  END IF;
  INSERT INTO public.journal_cloud_entitlements(user_id,state,source_provider,source_environment,last_verified_at,expires_at)
    VALUES (qa,'active','revenuecat','PRODUCTION',marker,clock_timestamp() + interval '1 hour')
    ON CONFLICT (user_id) DO UPDATE SET expires_at = excluded.expires_at
      WHERE journal_cloud_entitlements.last_verified_at = marker AND journal_cloud_entitlements.state = 'active'
        AND journal_cloud_entitlements.source_environment = 'PRODUCTION' AND journal_cloud_entitlements.source_provider = 'revenuecat';
  IF NOT FOUND THEN RAISE EXCEPTION 'Existing entitlement is outside this rehearsal'; END IF;
END;
$window$;
COMMIT;
SELECT EXISTS (SELECT 1 FROM public.journal_cloud_entitlements e JOIN auth.users a ON a.id = e.user_id
  WHERE a.email = 'journal-first-android-qa-31@example.org' AND e.last_verified_at = timestamptz '2000-01-01 00:31:00+00'
    AND e.expires_at > clock_timestamp()) AS android_first_phone_ready;
