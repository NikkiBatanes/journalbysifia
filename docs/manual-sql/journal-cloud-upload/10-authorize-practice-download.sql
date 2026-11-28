-- Run the full file manually as postgres after Step 09 passes.
-- Installs a server-only permission check for one signed practice download.
-- Rehearses the check on the existing synthetic fixture inside a savepoint.
-- The saved file, quota, temporary access expiry and device state are preserved.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_authorize_practice_download(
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
    WHERE u.user_id = p_owner AND u.snapshot_id = p_snapshot AND r.ciphertext_bytes BETWEEN 1 AND 16384;
  IF NOT FOUND OR least(access_deadline, challenge_deadline) <= clock_timestamp() THEN
    RAISE EXCEPTION 'Practice download unavailable' USING ERRCODE = '42501';
  END IF;
  UPDATE journal_cloud_private.upload_devices
    SET prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint;
  RETURN result;
END;
$authorize$;

REVOKE ALL ON FUNCTION public.journal_cloud_authorize_practice_download(uuid,bytea,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_authorize_practice_download(uuid,bytea,uuid,uuid)
  TO service_role;

SAVEPOINT practice_check;
DO $test$
DECLARE
  qa uuid;
  device bytea;
  snapshot uuid;
  expected jsonb;
  challenge uuid := gen_random_uuid();
  rpc constant regprocedure := 'public.journal_cloud_authorize_practice_download(uuid,bytea,uuid,uuid)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
     OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected download function permissions';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('journal_cloud_private.upload_devices'::regclass,'public.journal_cloud_entitlements'::regclass)) THEN
    RAISE EXCEPTION 'Custom triggers require review before exercising the fixture';
  END IF;
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'test@sifia.app' FOR UPDATE;
  SELECT u.snapshot_id,u.key_fingerprint,
    jsonb_build_object('bytes',r.ciphertext_bytes,'sha256',encode(u.encrypted_manifest_sha256,'hex'))
    INTO STRICT snapshot,device,expected FROM journal_cloud_private.snapshot_uploads u
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id) WHERE u.user_id = qa;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa) THEN
    RAISE EXCEPTION 'Expected a rehearsal account without a billing source';
  END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '1 minute'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing marked practice entitlement'; END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = challenge,
    prepare_challenge_expires_at = clock_timestamp() + interval '1 minute'
    WHERE user_id = qa AND key_fingerprint = device AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing enrolled practice device'; END IF;

  BEGIN
    PERFORM public.journal_cloud_authorize_practice_download(qa, device, challenge, gen_random_uuid());
    RAISE EXCEPTION 'Unknown snapshot accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.journal_cloud_authorize_practice_download(qa,device,challenge,snapshot) IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Stored practice metadata mismatch';
  END IF;
  BEGIN
    PERFORM public.journal_cloud_authorize_practice_download(qa,device,challenge,snapshot);
    RAISE EXCEPTION 'Used challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
ROLLBACK TO SAVEPOINT practice_check;
RELEASE SAVEPOINT practice_check;
COMMIT;

SELECT to_regprocedure('public.journal_cloud_authorize_practice_download(uuid,bytea,uuid,uuid)') IS NOT NULL
  AS practice_download_authorization_installed;
