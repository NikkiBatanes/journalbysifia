-- Run this whole file manually after the newly registered test phone uploads its sample.
-- Enables a signed download for that confirmed test login's first device and exact snapshot.
-- Renews the marked QA access for one hour. No journal content is read or written.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_authorize_first_phone_download(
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
    WHERE e.user_id = p_owner AND a.email = 'journal-first-device-qa-26@example.org' AND a.email_confirmed_at IS NOT NULL
      AND e.state = 'active' AND e.source_environment = 'PRODUCTION' AND e.source_provider = 'revenuecat'
      AND e.last_verified_at = timestamptz '2000-01-01 00:27:00+00'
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

REVOKE ALL ON FUNCTION public.journal_cloud_authorize_first_phone_download(uuid,bytea,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_authorize_first_phone_download(uuid,bytea,uuid,uuid) TO service_role;

DO $verify$
DECLARE
  qa uuid;
  rpc constant regprocedure := 'public.journal_cloud_authorize_first_phone_download(uuid,bytea,uuid,uuid)'::regprocedure;
BEGIN
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'journal-first-device-qa-26@example.org'
    AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc,'EXECUTE')
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.journal_cloud_entitlements'::regclass
      AND NOT tgisinternal AND tgenabled <> 'D')
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.vaults v
      JOIN journal_cloud_private.upload_devices d ON d.user_id = v.user_id AND d.key_fingerprint = v.first_device
      JOIN journal_cloud_private.snapshot_uploads u ON u.user_id = v.user_id AND u.key_fingerprint = d.key_fingerprint
      JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
        AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
      WHERE v.user_id = qa AND d.revoked_at IS NULL)
    THEN RAISE EXCEPTION 'Expected the enrolled test phone, its practice upload, and server-only permissions'; END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '1 hour'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:27:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing marked test entitlement'; END IF;
END;
$verify$;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_authorize_first_phone_download(uuid,bytea,uuid,uuid)') IS NOT NULL
  AS first_phone_restore_ready;
