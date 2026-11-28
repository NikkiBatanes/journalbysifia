-- Run this whole file manually in siFia Supabase SQL Editor as postgres.
-- Installs a service-only function restricted to the marked QA account.
-- Temporary device and entitlement test changes roll back before commit.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_enroll_practice_device(
  p_owner uuid, p_approver bytea, p_candidate bytea, p_challenge uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $enroll$
DECLARE
  expiry timestamptz;
BEGIN
  IF p_owner IS DISTINCT FROM 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24'::uuid
     OR pg_catalog.octet_length(p_approver) IS DISTINCT FROM 32
     OR pg_catalog.octet_length(p_candidate) IS DISTINCT FROM 32
     OR p_approver = p_candidate OR p_challenge IS NULL THEN
    RAISE insufficient_privilege;
  END IF;
  -- Serialize admissions for this owner. The Edge function has verified both
  -- signatures over this exact owner, project, challenge and ordered key pair.
  SELECT e.expires_at INTO expiry FROM public.journal_cloud_entitlements e
    JOIN auth.users a ON a.id = e.user_id
    WHERE e.user_id = p_owner AND a.email = 'test@sifia.app' AND a.email_confirmed_at IS NOT NULL
      AND e.state = 'active' AND e.source_provider = 'revenuecat' AND e.source_environment = 'PRODUCTION'
      AND e.last_verified_at = timestamptz '2000-01-01 00:07:00+00'
      AND NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources s WHERE s.owner_user_id = p_owner)
    FOR UPDATE OF e;
  IF NOT FOUND OR expiry IS NULL OR expiry <= pg_catalog.clock_timestamp() THEN RAISE insufficient_privilege; END IF;

  PERFORM 1 FROM journal_cloud_private.upload_devices
    WHERE user_id = p_owner AND key_fingerprint = p_approver AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    WHERE user_id = p_owner AND key_fingerprint = p_approver AND prepare_challenge = p_challenge
      AND prepare_challenge_expires_at > pg_catalog.clock_timestamp() AND expiry > pg_catalog.clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  INSERT INTO journal_cloud_private.upload_devices (user_id, key_fingerprint)
    VALUES (p_owner, p_candidate) ON CONFLICT (user_id, key_fingerprint) DO NOTHING;
  -- A retry with a fresh approval can confirm an existing active key.
  -- A removed key must never be reactivated through pairing.
  PERFORM 1 FROM journal_cloud_private.upload_devices
    WHERE user_id = p_owner AND key_fingerprint = p_candidate AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  RETURN true;
END;
$enroll$;
REVOKE ALL ON FUNCTION public.journal_cloud_enroll_practice_device(uuid,bytea,bytea,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_enroll_practice_device(uuid,bytea,bytea,uuid) TO service_role;

SAVEPOINT practice_checks;
DO $check$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  trusted constant bytea := decode('5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941','hex');
  candidate constant bytea := extensions.gen_random_bytes(32);
  nonce uuid := gen_random_uuid();
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,'journal_cloud_private.upload_devices'::regclass))
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa AND key_fingerprint = candidate)
    THEN RAISE EXCEPTION 'Review the practice fixture before continuing'; END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the marked test account'; END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = nonce, prepare_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = trusted AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the trusted practice iPhone'; END IF;

  IF public.journal_cloud_enroll_practice_device(qa,trusted,candidate,nonce) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Expected approval'; END IF;
  BEGIN
    PERFORM public.journal_cloud_enroll_practice_device(qa,trusted,candidate,nonce);
    RAISE EXCEPTION 'Consumed approval accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  nonce := gen_random_uuid();
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = nonce, prepare_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = trusted;
  PERFORM public.journal_cloud_enroll_practice_device(qa,trusted,candidate,nonce);
  UPDATE journal_cloud_private.upload_devices SET revoked_at = clock_timestamp() WHERE user_id = qa AND key_fingerprint = candidate;
  nonce := gen_random_uuid();
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = nonce, prepare_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = trusted;
  BEGIN
    PERFORM public.journal_cloud_enroll_practice_device(qa,trusted,candidate,nonce);
    RAISE EXCEPTION 'Removed device readmitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$check$;
ROLLBACK TO SAVEPOINT practice_checks;
RELEASE SAVEPOINT practice_checks;

DO $grants$
DECLARE fn constant regprocedure := 'public.journal_cloud_enroll_practice_device(uuid,bytea,bytea,uuid)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
     OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected enrollment grants'; END IF;
END;
$grants$;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_enroll_practice_device(uuid,bytea,bytea,uuid)') IS NOT NULL AS practice_device_approval_ready;
