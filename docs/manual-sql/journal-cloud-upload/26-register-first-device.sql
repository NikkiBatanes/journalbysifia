-- Run the entire file once in the siFia Supabase SQL Editor as postgres.
-- Adds private first-device registration and two server-only RPCs. No app rollout.
-- Checks below use one random, loginless Auth fixture and roll it back before commit.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $baseline$
BEGIN
  IF md5(pg_get_functiondef('public.journal_cloud_has_upload_entitlement()'::regprocedure))
       IS DISTINCT FROM '399d72e42657428b1714fe3c161c766f'
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('auth.users'::regclass, 'public.journal_cloud_entitlements'::regclass,
                      'journal_cloud_private.upload_devices'::regclass))
    OR EXISTS (SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role')) r(role_name)
      WHERE has_schema_privilege(role_name,'journal_cloud_private','USAGE,CREATE')
        OR has_table_privilege(role_name,'journal_cloud_private.upload_devices','INSERT,UPDATE,DELETE,TRUNCATE'))
    OR EXISTS (SELECT 1 FROM pg_class WHERE oid IN ('journal_cloud_private.upload_devices'::regclass,
      'public.journal_cloud_entitlements'::regclass) AND NOT (relrowsecurity AND relforcerowsecurity))
    OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace IN ('public'::regnamespace,'journal_cloud_private'::regnamespace)
      AND proname IN ('journal_cloud_begin_first_device','journal_cloud_confirm_first_device'))
  THEN RAISE EXCEPTION 'First-device baseline changed; review before applying'; END IF;
END;
$baseline$;

CREATE TABLE journal_cloud_private.first_device_challenges (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  candidate bytea NOT NULL CHECK (octet_length(candidate) = 32),
  challenge uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE journal_cloud_private.vaults (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  vault_id uuid NOT NULL UNIQUE,
  first_device bytea NOT NULL CHECK (octet_length(first_device) = 32),
  registration_challenge uuid NOT NULL,
  wrapped bytea NOT NULL CHECK (octet_length(wrapped) = 73 AND get_byte(wrapped,0) = 1),
  key_digest bytea NOT NULL CHECK (octet_length(key_digest) = 32),
  recovery_verifier bytea NOT NULL CHECK (octet_length(recovery_verifier) = 32)
);
ALTER TABLE journal_cloud_private.vaults ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.vaults FORCE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.first_device_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.first_device_challenges FORCE ROW LEVEL SECURITY;
REVOKE ALL ON journal_cloud_private.vaults, journal_cloud_private.first_device_challenges
  FROM PUBLIC, anon, authenticated, service_role;

-- Serialize enrollment and billing changes on the same owner's entitlement row.
CREATE FUNCTION journal_cloud_private.lock_first_device_entitlement(p_owner uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $lock$
BEGIN
  PERFORM 1 FROM public.journal_cloud_entitlements e WHERE e.user_id = p_owner
    AND e.state = 'active' AND e.source_provider = 'revenuecat' AND e.source_environment = 'PRODUCTION'
    AND (e.expires_at IS NULL OR e.expires_at > clock_timestamp()) FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
END;
$lock$;
REVOKE ALL ON FUNCTION journal_cloud_private.lock_first_device_entitlement(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.journal_cloud_begin_first_device(p_owner uuid, p_candidate bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $begin_device$
DECLARE
  pending journal_cloud_private.first_device_challenges%ROWTYPE;
BEGIN
  IF octet_length(p_candidate) IS DISTINCT FROM 32 THEN RAISE invalid_parameter_value; END IF;
  PERFORM journal_cloud_private.lock_first_device_entitlement(p_owner);
  IF EXISTS (SELECT 1 FROM journal_cloud_private.vaults WHERE user_id = p_owner)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = p_owner)
    THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO pending FROM journal_cloud_private.first_device_challenges WHERE user_id = p_owner;
  IF FOUND AND pending.expires_at > clock_timestamp() THEN
    IF pending.candidate <> p_candidate THEN RAISE insufficient_privilege; END IF;
    RETURN pending.challenge;
  END IF;
  INSERT INTO journal_cloud_private.first_device_challenges(user_id,candidate,challenge,expires_at)
    VALUES (p_owner,p_candidate,gen_random_uuid(),clock_timestamp() + interval '2 minutes')
    ON CONFLICT (user_id) DO UPDATE SET candidate = excluded.candidate,
      challenge = excluded.challenge, expires_at = excluded.expires_at RETURNING * INTO pending;
  RETURN pending.challenge;
END;
$begin_device$;

-- Trusted server authenticates the account and verifies BOTH the candidate and
-- recovery-key signatures on the same project, owner, nonce and vault material.
CREATE FUNCTION public.journal_cloud_confirm_first_device(p_owner uuid, p_candidate bytea, p_challenge uuid,
  p_vault uuid, p_wrapped bytea, p_digest bytea, p_verifier bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $confirm$
BEGIN
  IF p_challenge IS NULL OR p_vault IS NULL OR octet_length(p_candidate) IS DISTINCT FROM 32
    OR octet_length(p_wrapped) IS DISTINCT FROM 73 OR octet_length(p_digest) IS DISTINCT FROM 32
    OR octet_length(p_verifier) IS DISTINCT FROM 32 THEN RAISE invalid_parameter_value; END IF;
  IF get_byte(p_wrapped,0) <> 1 THEN RAISE invalid_parameter_value; END IF;
  PERFORM journal_cloud_private.lock_first_device_entitlement(p_owner);
  -- A lost acknowledgement may repeat the exact confirmed request. Never
  -- reactivate a removed device or replace existing recovery material on retry.
  IF EXISTS (SELECT 1 FROM journal_cloud_private.vaults v JOIN journal_cloud_private.upload_devices d
    ON d.user_id = v.user_id AND d.key_fingerprint = v.first_device AND d.revoked_at IS NULL
    WHERE v.user_id = p_owner AND v.vault_id = p_vault AND v.registration_challenge = p_challenge
      AND v.first_device = p_candidate AND v.wrapped = p_wrapped AND v.key_digest = p_digest
      AND v.recovery_verifier = p_verifier) THEN RETURN p_vault; END IF;
  IF EXISTS (SELECT 1 FROM journal_cloud_private.vaults WHERE user_id = p_owner)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = p_owner)
    THEN RAISE insufficient_privilege; END IF;
  DELETE FROM journal_cloud_private.first_device_challenges WHERE user_id = p_owner AND candidate = p_candidate
    AND challenge = p_challenge AND expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  INSERT INTO journal_cloud_private.vaults(user_id,vault_id,first_device,registration_challenge,wrapped,key_digest,recovery_verifier)
    VALUES (p_owner,p_vault,p_candidate,p_challenge,p_wrapped,p_digest,p_verifier);
  INSERT INTO journal_cloud_private.upload_devices(user_id,key_fingerprint) VALUES (p_owner,p_candidate);
  RETURN p_vault;
END;
$confirm$;
REVOKE ALL ON FUNCTION public.journal_cloud_begin_first_device(uuid,bytea),
  public.journal_cloud_confirm_first_device(uuid,bytea,uuid,uuid,bytea,bytea,bytea) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_begin_first_device(uuid,bytea),
  public.journal_cloud_confirm_first_device(uuid,bytea,uuid,uuid,bytea,bytea,bytea) TO service_role;

SAVEPOINT registration_test;
DO $tests$
DECLARE
  account uuid := gen_random_uuid();
  device bytea := extensions.gen_random_bytes(32);
  verifier bytea := extensions.gen_random_bytes(32);
  box bytea := decode('01','hex') || extensions.gen_random_bytes(72);
  digest bytea := extensions.gen_random_bytes(32);
  vault uuid := gen_random_uuid();
  nonce uuid;
  old_nonce uuid;
BEGIN
  INSERT INTO auth.users(id) VALUES (account);
  INSERT INTO public.journal_cloud_entitlements(user_id,state,source_provider,source_environment,last_verified_at)
    VALUES (account,'active','revenuecat','SANDBOX',now());
  BEGIN
    PERFORM public.journal_cloud_begin_first_device(account,device);
    RAISE EXCEPTION 'Sandbox entitlement accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE public.journal_cloud_entitlements SET source_environment = 'PRODUCTION' WHERE user_id = account;
  nonce := public.journal_cloud_begin_first_device(account,device);
  IF nonce IS NULL OR public.journal_cloud_begin_first_device(account,device) IS DISTINCT FROM nonce
    THEN RAISE EXCEPTION 'Challenge retry mismatch'; END IF;
  BEGIN
    PERFORM public.journal_cloud_begin_first_device(account,extensions.gen_random_bytes(32));
    RAISE EXCEPTION 'Second candidate displaced pending device';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE journal_cloud_private.first_device_challenges SET expires_at = now() WHERE user_id = account;
  BEGIN
    PERFORM public.journal_cloud_confirm_first_device(account,device,nonce,vault,box,digest,verifier);
    RAISE EXCEPTION 'Expired challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  old_nonce := nonce;
  nonce := public.journal_cloud_begin_first_device(account,device);
  IF nonce IS NOT DISTINCT FROM old_nonce THEN RAISE EXCEPTION 'Challenge was not renewed'; END IF;
  UPDATE public.journal_cloud_entitlements SET state = 'inactive' WHERE user_id = account;
  BEGIN
    PERFORM public.journal_cloud_confirm_first_device(account,device,nonce,vault,box,digest,verifier);
    RAISE EXCEPTION 'Inactive account accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE public.journal_cloud_entitlements SET state = 'active' WHERE user_id = account;
  IF public.journal_cloud_confirm_first_device(account,device,nonce,vault,box,digest,verifier) IS DISTINCT FROM vault
    THEN RAISE EXCEPTION 'First device registration failed'; END IF;
  IF public.journal_cloud_confirm_first_device(account,device,nonce,vault,box,digest,verifier) IS DISTINCT FROM vault
    THEN RAISE EXCEPTION 'Exact confirmation retry failed'; END IF;
  IF EXISTS (SELECT 1 FROM journal_cloud_private.first_device_challenges WHERE user_id = account)
    THEN RAISE EXCEPTION 'Challenge survived registration'; END IF;
  BEGIN
    PERFORM public.journal_cloud_confirm_first_device(account,device,nonce,vault,box,verifier,verifier);
    RAISE EXCEPTION 'Different key digest accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE journal_cloud_private.upload_devices SET revoked_at = now() WHERE user_id = account;
  BEGIN
    PERFORM public.journal_cloud_confirm_first_device(account,device,nonce,vault,box,digest,verifier);
    RAISE EXCEPTION 'Revoked device accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.journal_cloud_begin_first_device(account,device);
    RAISE EXCEPTION 'Existing vault allowed another first device';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$tests$;
ROLLBACK TO SAVEPOINT registration_test;
RELEASE SAVEPOINT registration_test;

DO $verify$
DECLARE
  rpc regprocedure;
  rel regclass;
BEGIN
  FOREACH rpc IN ARRAY ARRAY['public.journal_cloud_begin_first_device(uuid,bytea)'::regprocedure,
    'public.journal_cloud_confirm_first_device(uuid,bytea,uuid,uuid,bytea,bytea,bytea)'::regprocedure] LOOP
    IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
      OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected RPC grants'; END IF;
  END LOOP;
  FOREACH rel IN ARRAY ARRAY['journal_cloud_private.vaults'::regclass,'journal_cloud_private.first_device_challenges'::regclass] LOOP
    IF EXISTS (SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role')) r(role_name)
      WHERE has_table_privilege(role_name,rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
      THEN RAISE EXCEPTION 'Unexpected direct table access'; END IF;
  END LOOP;
END;
$verify$;
COMMIT;

SELECT to_regprocedure('public.journal_cloud_confirm_first_device(uuid,bytea,uuid,uuid,bytea,bytea,bytea)') IS NOT NULL
  AS first_device_registration_ready;
