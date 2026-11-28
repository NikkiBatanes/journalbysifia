-- Run the full file in one siFia Supabase SQL Editor tab as postgres.
-- Revision 2: passes the verified owner explicitly without changing JWT settings.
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

-- Mobile requests a challenge as the signed-in user. Only the trusted Edge
-- handler may submit the authenticated owner and verified proof to prepare.
CREATE FUNCTION public.journal_cloud_request_prepare_challenge(p_fingerprint bytea)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
  SELECT journal_cloud_private.issue_prepare_challenge(p_fingerprint)
$fn$;

-- The existing private entry points still derive their owner from auth.uid().
-- The server reuses their locking, quota, manifest and replay checks.
CREATE FUNCTION journal_cloud_private.reserve_snapshot_for_owner(
  owner_id uuid, p_snapshot_id uuid, p_ciphertext_bytes bigint
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $reserve$
DECLARE
  byte_limit bigint;
  entitlement_expiry timestamptz;
  previous_bytes bigint;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'A signed-in owner is required' USING ERRCODE = '42501';
  END IF;
  IF p_snapshot_id IS NULL OR p_ciphertext_bytes IS NULL OR p_ciphertext_bytes <= 0 THEN
    RAISE EXCEPTION 'A snapshot ID and positive byte count are required' USING ERRCODE = '22023';
  END IF;
  SELECT storage_limit_bytes, expires_at INTO byte_limit, entitlement_expiry
    FROM public.journal_cloud_entitlements
    WHERE user_id = owner_id AND state = 'active' AND source_provider = 'revenuecat'
      AND source_environment = 'PRODUCTION'
      AND (expires_at IS NULL OR expires_at > pg_catalog.statement_timestamp()) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active Journal Cloud is required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO journal_cloud_private.quota_accounts (user_id) VALUES (owner_id)
    ON CONFLICT (user_id) DO NOTHING;
  -- Serialize requests for this owner, including two attempts with the same ID.
  PERFORM 1 FROM journal_cloud_private.quota_accounts WHERE user_id = owner_id FOR UPDATE;
  IF entitlement_expiry <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Journal Cloud expired' USING ERRCODE = '42501';
  END IF;
  SELECT ciphertext_bytes INTO previous_bytes FROM journal_cloud_private.snapshot_reservations
    WHERE user_id = owner_id AND snapshot_id = p_snapshot_id;
  IF FOUND THEN
    IF previous_bytes <> p_ciphertext_bytes THEN
      RAISE EXCEPTION 'Snapshot size differs from its reservation' USING ERRCODE = '22023';
    END IF;
    RETURN p_snapshot_id;
  END IF;
  UPDATE journal_cloud_private.quota_accounts SET allocated_bytes = allocated_bytes + p_ciphertext_bytes
    WHERE user_id = owner_id AND p_ciphertext_bytes <= byte_limit - allocated_bytes;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal Cloud storage limit reached' USING ERRCODE = '23514';
  END IF;
  INSERT INTO journal_cloud_private.snapshot_reservations (user_id, snapshot_id, ciphertext_bytes)
    VALUES (owner_id, p_snapshot_id, p_ciphertext_bytes);
  RETURN p_snapshot_id;
END;
$reserve$;
REVOKE ALL ON FUNCTION journal_cloud_private.reserve_snapshot_for_owner(uuid,uuid,bigint)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION journal_cloud_private.reserve_snapshot(
  p_snapshot_id uuid, p_ciphertext_bytes bigint
) RETURNS uuid LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT journal_cloud_private.reserve_snapshot_for_owner(auth.uid(),p_snapshot_id,p_ciphertext_bytes)
$fn$;

CREATE FUNCTION journal_cloud_private.prepare_snapshot_for_owner(
  owner_id uuid, p_verified_key_fingerprint bytea, p_snapshot_id uuid, p_ciphertext_bytes bigint, p_encrypted_manifest_sha256 bytea
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $prepare$
DECLARE
  existing journal_cloud_private.snapshot_uploads%ROWTYPE;
BEGIN
  PERFORM 1 FROM journal_cloud_private.upload_devices
    WHERE user_id = owner_id AND key_fingerprint = p_verified_key_fingerprint AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An enrolled active device is required' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.octet_length(p_encrypted_manifest_sha256) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'An encrypted manifest SHA-256 digest is required' USING ERRCODE = '22023';
  END IF;
  -- Also locks the owner's quota row through the end of this transaction.
  PERFORM journal_cloud_private.reserve_snapshot_for_owner(owner_id,p_snapshot_id,p_ciphertext_bytes);
  SELECT * INTO existing FROM journal_cloud_private.snapshot_uploads
    WHERE user_id = owner_id AND snapshot_id = p_snapshot_id;
  IF FOUND THEN
    IF existing.key_fingerprint <> p_verified_key_fingerprint
      OR existing.encrypted_manifest_sha256 <> p_encrypted_manifest_sha256 THEN
      RAISE EXCEPTION 'Snapshot ID is bound to different upload details' USING ERRCODE = '22023';
    END IF;
  ELSE
    INSERT INTO journal_cloud_private.snapshot_uploads
      (user_id,snapshot_id,key_fingerprint,encrypted_manifest_sha256)
      VALUES (owner_id,p_snapshot_id,p_verified_key_fingerprint,p_encrypted_manifest_sha256);
  END IF;
  RETURN p_snapshot_id;
END;
$prepare$;
REVOKE ALL ON FUNCTION journal_cloud_private.prepare_snapshot_for_owner(uuid,bytea,uuid,bigint,bytea)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION journal_cloud_private.prepare_snapshot(
  p_verified_key_fingerprint bytea, p_snapshot_id uuid, p_ciphertext_bytes bigint, p_encrypted_manifest_sha256 bytea
) RETURNS uuid LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT journal_cloud_private.prepare_snapshot_for_owner(auth.uid(),p_verified_key_fingerprint,p_snapshot_id,p_ciphertext_bytes,p_encrypted_manifest_sha256)
$fn$;

CREATE FUNCTION journal_cloud_private.prepare_verified_snapshot_for_owner(
  owner_id uuid, p_fingerprint bytea, p_challenge uuid, p_snapshot uuid, p_bytes bigint, p_manifest_sha256 bytea
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $consume$
DECLARE
  deadline timestamptz;
BEGIN
  SELECT prepare_challenge_expires_at INTO deadline FROM journal_cloud_private.upload_devices
    WHERE user_id = owner_id AND key_fingerprint = p_fingerprint AND revoked_at IS NULL
      AND prepare_challenge = p_challenge FOR UPDATE;
  IF NOT FOUND OR deadline <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'A fresh device challenge is required' USING ERRCODE = '42501';
  END IF;
  PERFORM journal_cloud_private.prepare_snapshot_for_owner(owner_id,p_fingerprint,p_snapshot,p_bytes,p_manifest_sha256);
  IF deadline <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Device challenge expired during preparation' USING ERRCODE = '42501';
  END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    WHERE user_id = owner_id AND key_fingerprint = p_fingerprint;
  RETURN p_snapshot;
END;
$consume$;
REVOKE ALL ON FUNCTION journal_cloud_private.prepare_verified_snapshot_for_owner(uuid,bytea,uuid,uuid,bigint,bytea)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION journal_cloud_private.prepare_verified_snapshot(
  p_fingerprint bytea, p_challenge uuid, p_snapshot uuid, p_bytes bigint, p_manifest_sha256 bytea
) RETURNS uuid LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT journal_cloud_private.prepare_verified_snapshot_for_owner(auth.uid(),p_fingerprint,p_challenge,p_snapshot,p_bytes,p_manifest_sha256)
$fn$;

CREATE FUNCTION public.journal_cloud_prepare_from_verified_device(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid, p_snapshot uuid,
  p_bytes bigint, p_manifest_sha256 bytea
) RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
  SELECT journal_cloud_private.prepare_verified_snapshot_for_owner(
    p_owner,p_fingerprint,p_challenge,p_snapshot,p_bytes,p_manifest_sha256)
$fn$;

REVOKE ALL ON FUNCTION public.journal_cloud_request_prepare_challenge(bytea),
  public.journal_cloud_prepare_from_verified_device(uuid,bytea,uuid,uuid,bigint,bytea)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_request_prepare_challenge(bytea) TO authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_prepare_from_verified_device(uuid,bytea,uuid,uuid,bigint,bytea) TO service_role;

DO $permissions$
DECLARE
  issue constant regprocedure := 'public.journal_cloud_request_prepare_challenge(bytea)'::regprocedure;
  prepare constant regprocedure := 'public.journal_cloud_prepare_from_verified_device(uuid,bytea,uuid,uuid,bigint,bytea)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',issue,'EXECUTE') OR has_function_privilege('anon',prepare,'EXECUTE')
    OR NOT has_function_privilege('authenticated',issue,'EXECUTE')
    OR has_function_privilege('authenticated',prepare,'EXECUTE')
    OR NOT has_function_privilege('service_role',prepare,'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected snapshot request permissions';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role')) AS c(role_name)
    CROSS JOIN (VALUES
      ('journal_cloud_private.reserve_snapshot_for_owner(uuid,uuid,bigint)'::regprocedure),
      ('journal_cloud_private.prepare_snapshot_for_owner(uuid,bytea,uuid,bigint,bytea)'::regprocedure),
      ('journal_cloud_private.prepare_verified_snapshot_for_owner(uuid,bytea,uuid,uuid,bigint,bytea)'::regprocedure)
    ) AS f(fn)
    WHERE has_schema_privilege(c.role_name,'journal_cloud_private','USAGE')
       OR has_function_privilege(c.role_name,f.fn,'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Unexpected access to private snapshot helpers';
  END IF;
END;
$permissions$;

SAVEPOINT rehearsal;
DO $seed$
DECLARE
  challenge uuid;
  qa constant uuid := current_setting('journal_qa.fixture_id')::uuid;
BEGIN
  INSERT INTO journal_cloud_private.upload_devices (user_id,key_fingerprint)
    VALUES (qa,decode(repeat('11',32),'hex'));
  -- Simulate an already issued challenge for the server-role rehearsal.
  -- Challenge generation and expiry were exercised during Step 05.
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = gen_random_uuid(),
    prepare_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = decode(repeat('11',32),'hex')
    RETURNING prepare_challenge INTO STRICT challenge;
  PERFORM set_config('journal_qa.challenge',challenge::text,true);
END;
$seed$;

SET LOCAL ROLE authenticated;
DO $client$
BEGIN
  IF auth.uid() IS NULL THEN
    BEGIN
      PERFORM public.journal_cloud_request_prepare_challenge(decode(repeat('11',32),'hex'));
      RAISE EXCEPTION 'Unenrolled caller received a challenge';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END IF;
END;
$client$;
RESET ROLE;

-- A valid fixture challenge alone cannot reserve space without paid access.
SET LOCAL ROLE service_role;
DO $unpaid$
BEGIN
  BEGIN
    PERFORM public.journal_cloud_prepare_from_verified_device(
      current_setting('journal_qa.fixture_id')::uuid,decode(repeat('11',32),'hex'),
      current_setting('journal_qa.challenge')::uuid,gen_random_uuid(),10,decode(repeat('aa',32),'hex'));
    RAISE EXCEPTION 'Reservation accepted without paid access';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$unpaid$;
RESET ROLE;
INSERT INTO public.journal_cloud_entitlements
  (user_id,state,source_provider,source_environment,last_verified_at,expires_at)
  VALUES (current_setting('journal_qa.fixture_id')::uuid,'active','revenuecat','PRODUCTION',now(),now()+interval '1 hour');

SET LOCAL ROLE service_role;
DO $prepare$
DECLARE
  qa constant uuid := current_setting('journal_qa.fixture_id')::uuid;
  challenge constant uuid := current_setting('journal_qa.challenge')::uuid;
  snapshot constant uuid := gen_random_uuid();
  outer_identity constant uuid := auth.uid();
  outer_claims constant text := current_setting('request.jwt.claims',true);
  device constant bytea := decode(repeat('11',32),'hex');
  digest constant bytea := decode(repeat('aa',32),'hex');
BEGIN
  BEGIN
    PERFORM public.journal_cloud_prepare_from_verified_device(gen_random_uuid(),device,challenge,snapshot,10,digest);
    RAISE EXCEPTION 'Challenge accepted for a different owner';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.journal_cloud_prepare_from_verified_device(qa,device,challenge,snapshot,10,digest)
     IS DISTINCT FROM snapshot THEN RAISE EXCEPTION 'Snapshot preparation failed'; END IF;
  IF auth.uid() IS DISTINCT FROM outer_identity
    OR current_setting('request.jwt.claims',true) IS DISTINCT FROM outer_claims THEN
    RAISE EXCEPTION 'Caller claims changed after preparation';
  END IF;
  BEGIN
    PERFORM public.journal_cloud_prepare_from_verified_device(qa,device,challenge,snapshot,10,digest);
    RAISE EXCEPTION 'Consumed challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$prepare$;
RESET ROLE;
DO $check_reservation$
BEGIN
  IF (SELECT allocated_bytes FROM journal_cloud_private.quota_accounts
      WHERE user_id = current_setting('journal_qa.fixture_id')::uuid) IS DISTINCT FROM 10::bigint THEN
    RAISE EXCEPTION 'Unexpected rehearsal quota';
  END IF;
END;
$check_reservation$;
ROLLBACK TO SAVEPOINT rehearsal;
RELEASE SAVEPOINT rehearsal;
DO $cleanup$
DECLARE
  qa constant uuid := current_setting('journal_qa.fixture_id')::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.snapshot_uploads WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa) THEN
    RAISE EXCEPTION 'QA data was not rolled back';
  END IF;
END;
$cleanup$;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT to_regprocedure('public.journal_cloud_request_prepare_challenge(bytea)') IS NOT NULL
  AND to_regprocedure('public.journal_cloud_prepare_from_verified_device(uuid,bytea,uuid,uuid,bigint,bytea)') IS NOT NULL
  AS snapshot_request_bridge_installed;
