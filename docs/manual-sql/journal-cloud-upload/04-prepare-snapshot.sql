-- Run the entire file in one siFia Supabase SQL Editor tab as postgres.
-- No placeholders. Only the designated QA account is used for the rolled-back tests.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $guard$
DECLARE
  qa uuid;
BEGIN
  SELECT id INTO STRICT qa FROM auth.users
    WHERE email = 'journal-recovery-qa-b343a0fd@example.org' FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.journal_cloud_entitlements'::regclass
               AND NOT tgisinternal AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'Review the QA account or entitlement triggers before running the snapshot checks';
  END IF;
  PERFORM set_config('journal_qa.fixture_id',qa::text,true);
END;
$guard$;

-- The enrollment service must establish trust before registering a public-key fingerprint.
CREATE TABLE journal_cloud_private.upload_devices (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  key_fingerprint bytea NOT NULL CHECK (octet_length(key_fingerprint) = 32),
  revoked_at timestamptz,
  PRIMARY KEY (user_id, key_fingerprint)
);
CREATE TABLE journal_cloud_private.snapshot_uploads (
  user_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  key_fingerprint bytea NOT NULL,
  encrypted_manifest_sha256 bytea NOT NULL CHECK (octet_length(encrypted_manifest_sha256) = 32),
  PRIMARY KEY (user_id, snapshot_id),
  FOREIGN KEY (user_id, snapshot_id) REFERENCES journal_cloud_private.snapshot_reservations ON DELETE CASCADE,
  FOREIGN KEY (user_id, key_fingerprint) REFERENCES journal_cloud_private.upload_devices
);
ALTER TABLE journal_cloud_private.upload_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.upload_devices FORCE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.snapshot_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.snapshot_uploads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON journal_cloud_private.upload_devices, journal_cloud_private.snapshot_uploads
  FROM PUBLIC, anon, authenticated, service_role;

-- Trusted internal caller must verify proof of possession over this exact request
-- before supplying the fingerprint. Never expose this routine as a mobile RPC.
CREATE FUNCTION journal_cloud_private.prepare_snapshot(
  p_verified_key_fingerprint bytea, p_snapshot_id uuid, p_ciphertext_bytes bigint, p_encrypted_manifest_sha256 bytea
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $prepare$
DECLARE
  owner_id constant uuid := auth.uid();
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
  PERFORM journal_cloud_private.reserve_snapshot(p_snapshot_id,p_ciphertext_bytes);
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
REVOKE ALL ON FUNCTION journal_cloud_private.prepare_snapshot(bytea,uuid,bigint,bytea)
  FROM PUBLIC, anon, authenticated, service_role;

SAVEPOINT rehearsal;
DO $test$
DECLARE
  qa constant uuid := current_setting('journal_qa.fixture_id')::uuid;
  snapshot constant uuid := gen_random_uuid();
  device_a constant bytea := decode(repeat('11',32),'hex');
  device_b constant bytea := decode(repeat('22',32),'hex');
  digest_a constant bytea := decode(repeat('aa',32),'hex');
  digest_b constant bytea := decode(repeat('bb',32),'hex');
BEGIN
  PERFORM set_config('request.jwt.claim.sub',qa::text,true);
  INSERT INTO journal_cloud_private.upload_devices VALUES (qa,device_a,NULL),(qa,device_b,NULL);
  BEGIN
    PERFORM journal_cloud_private.prepare_snapshot(device_a,snapshot,10,digest_a);
    RAISE EXCEPTION 'Unpaid upload allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO public.journal_cloud_entitlements
    (user_id,state,source_provider,source_environment,last_verified_at,expires_at)
    VALUES (qa,'active','revenuecat','PRODUCTION',now(),now()+interval '2 minutes');
  BEGIN
    PERFORM journal_cloud_private.prepare_snapshot(digest_b,snapshot,10,digest_a);
    RAISE EXCEPTION 'Unknown device accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM journal_cloud_private.prepare_snapshot(device_a,snapshot,10,NULL);
    RAISE EXCEPTION 'Missing manifest accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF journal_cloud_private.prepare_snapshot(device_a,snapshot,10,digest_a) IS DISTINCT FROM snapshot THEN
    RAISE EXCEPTION 'First upload preparation failed';
  END IF;
  PERFORM journal_cloud_private.prepare_snapshot(device_a,snapshot,10,digest_a);
  BEGIN
    PERFORM journal_cloud_private.prepare_snapshot(device_b,snapshot,10,digest_a);
    RAISE EXCEPTION 'Different device reused a snapshot';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM journal_cloud_private.prepare_snapshot(device_a,snapshot,10,digest_b);
    RAISE EXCEPTION 'Different encrypted manifest accepted on retry';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  UPDATE journal_cloud_private.upload_devices SET revoked_at = now() WHERE user_id = qa AND key_fingerprint = device_a;
  BEGIN
    PERFORM journal_cloud_private.prepare_snapshot(device_a,snapshot,10,digest_a);
    RAISE EXCEPTION 'Revoked device resumed the upload';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT allocated_bytes FROM journal_cloud_private.quota_accounts WHERE user_id = qa) IS DISTINCT FROM 10::bigint
     OR (SELECT count(*) FROM journal_cloud_private.snapshot_uploads WHERE user_id = qa) <> 1
     OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.snapshot_uploads WHERE user_id = qa AND snapshot_id = snapshot
                    AND key_fingerprint = device_a AND encrypted_manifest_sha256 = digest_a) THEN
    RAISE EXCEPTION 'Prepared snapshot or charged bytes changed';
  END IF;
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
    OR EXISTS (SELECT 1 FROM journal_cloud_private.snapshot_uploads WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa) THEN
    RAISE EXCEPTION 'QA data was not rolled back';
  END IF;
  IF EXISTS (SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role')) AS client(role_name)
    WHERE has_schema_privilege(role_name,'journal_cloud_private','USAGE')
       OR has_function_privilege(role_name,'journal_cloud_private.prepare_snapshot(bytea,uuid,bigint,bytea)','EXECUTE')) THEN
    RAISE EXCEPTION 'Private snapshot preparation permissions need review';
  END IF;
END;
$verify$;
COMMIT;
SELECT to_regprocedure('journal_cloud_private.prepare_snapshot(bytea,uuid,bigint,bytea)') IS NOT NULL
  AS snapshot_preparation_function_exists;
