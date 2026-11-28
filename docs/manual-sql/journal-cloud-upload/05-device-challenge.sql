-- Run the full file in one siFia Supabase SQL Editor tab as postgres.
-- Uses the existing rehearsal identity. All test data is rolled back before commit.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $guard$
DECLARE
  qa uuid;
BEGIN
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'journal-recovery-qa-b343a0fd@example.org' FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
               AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,
                               'journal_cloud_private.upload_devices'::regclass,
                               'journal_cloud_private.snapshot_uploads'::regclass,
                               'journal_cloud_private.snapshot_reservations'::regclass,
                               'journal_cloud_private.quota_accounts'::regclass)) THEN
    RAISE EXCEPTION 'Review the rehearsal account or custom triggers before testing';
  END IF;
  PERFORM set_config('journal_qa.fixture_id',qa::text,true);
END;
$guard$;

-- At most one outstanding challenge per enrolled device. Expired values are
-- replaced in place. An already issued, unexpired challenge can be fetched again.
ALTER TABLE journal_cloud_private.upload_devices
  ADD COLUMN prepare_challenge uuid,
  ADD COLUMN prepare_challenge_expires_at timestamptz,
  ADD CHECK ((prepare_challenge IS NULL) = (prepare_challenge_expires_at IS NULL));

CREATE FUNCTION journal_cloud_private.issue_prepare_challenge(p_fingerprint bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $issue$
DECLARE
  owner_id constant uuid := auth.uid();
  challenge uuid;
  deadline timestamptz;
BEGIN
  SELECT prepare_challenge, prepare_challenge_expires_at INTO challenge, deadline
    FROM journal_cloud_private.upload_devices
    WHERE user_id = owner_id AND key_fingerprint = p_fingerprint AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.journal_cloud_has_upload_entitlement() THEN
    RAISE EXCEPTION 'Active device and Journal Cloud required' USING ERRCODE = '42501';
  END IF;
  IF deadline > pg_catalog.clock_timestamp() THEN
    RETURN challenge;
  END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = pg_catalog.gen_random_uuid(),
    prepare_challenge_expires_at = pg_catalog.clock_timestamp() + interval '2 minutes'
    WHERE user_id = owner_id AND key_fingerprint = p_fingerprint RETURNING prepare_challenge INTO challenge;
  RETURN challenge;
END;
$issue$;

-- Called only after server-side signature verification. Authorization, one-time
-- challenge consumption and the quota reservation share one transaction.
CREATE FUNCTION journal_cloud_private.prepare_verified_snapshot(
  p_fingerprint bytea, p_challenge uuid, p_snapshot uuid, p_bytes bigint, p_manifest_sha256 bytea
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $consume$
DECLARE
  owner_id constant uuid := auth.uid();
  deadline timestamptz;
BEGIN
  SELECT prepare_challenge_expires_at INTO deadline FROM journal_cloud_private.upload_devices
    WHERE user_id = owner_id AND key_fingerprint = p_fingerprint AND revoked_at IS NULL
      AND prepare_challenge = p_challenge FOR UPDATE;
  IF NOT FOUND OR deadline <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'A fresh device challenge is required' USING ERRCODE = '42501';
  END IF;
  PERFORM journal_cloud_private.prepare_snapshot(p_fingerprint,p_snapshot,p_bytes,p_manifest_sha256);
  IF deadline <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Device challenge expired during preparation' USING ERRCODE = '42501';
  END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    WHERE user_id = owner_id AND key_fingerprint = p_fingerprint;
  RETURN p_snapshot;
END;
$consume$;
REVOKE ALL ON FUNCTION journal_cloud_private.issue_prepare_challenge(bytea),
  journal_cloud_private.prepare_verified_snapshot(bytea,uuid,uuid,bigint,bytea)
  FROM PUBLIC, anon, authenticated, service_role;

SAVEPOINT rehearsal;
DO $test$
DECLARE
  qa constant uuid := current_setting('journal_qa.fixture_id')::uuid;
  device constant bytea := decode(repeat('11',32),'hex');
  other_device constant bytea := decode(repeat('22',32),'hex');
  digest constant bytea := decode(repeat('aa',32),'hex');
  snapshot constant uuid := gen_random_uuid();
  challenge uuid;
  fresh uuid;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',qa::text,true);
  INSERT INTO journal_cloud_private.upload_devices (user_id,key_fingerprint) VALUES (qa,device),(qa,other_device);
  INSERT INTO public.journal_cloud_entitlements
    (user_id,state,source_provider,source_environment,last_verified_at,expires_at)
    VALUES (qa,'active','revenuecat','PRODUCTION',now(),now()+interval '1 hour');
  challenge := journal_cloud_private.issue_prepare_challenge(device);
  IF challenge IS NULL OR journal_cloud_private.issue_prepare_challenge(device) IS DISTINCT FROM challenge THEN
    RAISE EXCEPTION 'Expected the outstanding device challenge';
  END IF;
  BEGIN
    PERFORM journal_cloud_private.prepare_verified_snapshot(other_device,challenge,snapshot,10,digest);
    RAISE EXCEPTION 'Other device used the challenge';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF journal_cloud_private.prepare_verified_snapshot(device,challenge,snapshot,10,digest) IS DISTINCT FROM snapshot THEN
    RAISE EXCEPTION 'First prepare failed';
  END IF;
  BEGIN
    PERFORM journal_cloud_private.prepare_verified_snapshot(device,challenge,snapshot,10,digest);
    RAISE EXCEPTION 'Used challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  fresh := journal_cloud_private.issue_prepare_challenge(device);
  IF fresh IS NULL OR fresh = challenge THEN RAISE EXCEPTION 'Expected a fresh challenge'; END IF;
  PERFORM journal_cloud_private.prepare_verified_snapshot(device,fresh,snapshot,10,digest);
  IF (SELECT allocated_bytes FROM journal_cloud_private.quota_accounts WHERE user_id = qa) IS DISTINCT FROM 10::bigint THEN
    RAISE EXCEPTION 'Repeated snapshot changed quota';
  END IF;
  challenge := journal_cloud_private.issue_prepare_challenge(device);
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge_expires_at = clock_timestamp() - interval '1 second'
    WHERE user_id = qa AND key_fingerprint = device;
  BEGIN
    PERFORM journal_cloud_private.prepare_verified_snapshot(device,challenge,snapshot,10,digest);
    RAISE EXCEPTION 'Expired challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  fresh := journal_cloud_private.issue_prepare_challenge(device);
  IF fresh IS NULL OR fresh = challenge THEN RAISE EXCEPTION 'Expired challenge was not replaced'; END IF;
  UPDATE journal_cloud_private.upload_devices SET revoked_at = now() WHERE user_id = qa AND key_fingerprint = device;
  BEGIN
    PERFORM journal_cloud_private.prepare_verified_snapshot(device,fresh,snapshot,10,digest);
    RAISE EXCEPTION 'Revoked device accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
ROLLBACK TO SAVEPOINT rehearsal;
RELEASE SAVEPOINT rehearsal;
DO $verify$
DECLARE
  qa constant uuid := current_setting('journal_qa.fixture_id')::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa) THEN
    RAISE EXCEPTION 'QA data was not rolled back';
  END IF;
  IF EXISTS (SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role')) AS c(role_name)
    WHERE has_schema_privilege(role_name,'journal_cloud_private','USAGE')
       OR has_function_privilege(role_name,'journal_cloud_private.issue_prepare_challenge(bytea)','EXECUTE')
       OR has_function_privilege(role_name,'journal_cloud_private.prepare_verified_snapshot(bytea,uuid,uuid,bigint,bytea)','EXECUTE')) THEN
    RAISE EXCEPTION 'Private challenge permissions need review';
  END IF;
END;
$verify$;
COMMIT;
SELECT to_regprocedure('journal_cloud_private.issue_prepare_challenge(bytea)') IS NOT NULL
  AND to_regprocedure('journal_cloud_private.prepare_verified_snapshot(bytea,uuid,uuid,bigint,bytea)') IS NOT NULL
  AS device_challenge_functions_exist;
