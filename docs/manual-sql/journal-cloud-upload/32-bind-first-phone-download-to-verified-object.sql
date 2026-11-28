-- Run the whole file manually in the siFia Supabase SQL Editor as postgres.
-- Bind first-phone downloads to the exact verified object shown in backup history.
-- The checks use the Android practice account and roll back every test change.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';
DO $guard$
DECLARE
  rpc constant regprocedure := 'public.journal_cloud_authorize_first_phone_download(uuid,bytea,uuid,uuid)'::regprocedure;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = rpc) NOT IN ('a5b41ee8bc6a77cc52c2b339791777bd','a1906d244a76feed8ac7f8efab4664fd')
    OR has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected first-phone download function or permissions';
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
    JOIN journal_cloud_private.verified_snapshot_objects v USING (user_id, snapshot_id)
    JOIN storage.objects o ON o.id = v.object_id AND o.bucket_id = 'journal-cloud-signed-practice'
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

SAVEPOINT android_fixture;
DO $verify$
DECLARE
  qa uuid;
  device bytea;
  sample uuid;
  challenge uuid := gen_random_uuid();
  verified jsonb;
BEGIN
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'journal-first-android-qa-31@example.org'
    AND email_confirmed_at IS NOT NULL;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '5 minutes'
    WHERE user_id = qa AND last_verified_at = timestamptz '2000-01-01 00:31:00+00'
      AND state = 'active' AND source_environment = 'PRODUCTION' AND source_provider = 'revenuecat';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing Android practice entitlement'; END IF;
  SELECT first_device INTO STRICT device FROM journal_cloud_private.vaults WHERE user_id = qa;
  SELECT snapshot_id INTO STRICT sample FROM journal_cloud_private.verified_snapshot_objects
    WHERE user_id = qa ORDER BY verified_at, snapshot_id LIMIT 1;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = challenge,
    prepare_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = device AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing registered Android practice phone'; END IF;

  -- Each expected denial rolls its fixture mutation back inside the exception block.
  BEGIN
    UPDATE journal_cloud_private.verified_snapshot_objects SET object_id = gen_random_uuid()
      WHERE user_id = qa AND snapshot_id = sample;
    PERFORM public.journal_cloud_authorize_first_phone_download(qa,device,challenge,sample);
    RAISE EXCEPTION 'A different object was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM journal_cloud_private.verified_snapshot_objects WHERE user_id = qa AND snapshot_id = sample;
    PERFORM public.journal_cloud_authorize_first_phone_download(qa,device,challenge,sample);
    RAISE EXCEPTION 'An unverified object was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  verified := public.journal_cloud_authorize_first_phone_download(qa,device,challenge,sample);
  IF verified IS NULL OR (verified->>'bytes')::bigint IS DISTINCT FROM 2141
    OR coalesce(verified->>'sha256','') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'The original verified sample was not authorized';
  END IF;
END;
$verify$;
ROLLBACK TO SAVEPOINT android_fixture;
RELEASE SAVEPOINT android_fixture;
COMMIT;
SELECT (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid =
  'public.journal_cloud_authorize_first_phone_download(uuid,bytea,uuid,uuid)'::regprocedure) = 'a1906d244a76feed8ac7f8efab4664fd'
  AS verified_object_download_ready;
