-- Run the entire file manually as postgres in the siFia Supabase SQL Editor.
-- Installs a private store for one encrypted recovery wrapper for the marked QA
-- account. The service verifies the device signature before calling either RPC.
-- The savepoint removes all temporary test rows and restores the previous expiry.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE TABLE journal_cloud_private.practice_vault_recovery (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
    CHECK (user_id = 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24'::uuid),
  vault_id uuid NOT NULL,
  wrapped bytea NOT NULL CHECK (octet_length(wrapped) = 73 AND get_byte(wrapped, 0) = 1),
  key_digest bytea NOT NULL CHECK (octet_length(key_digest) = 32)
);
ALTER TABLE journal_cloud_private.practice_vault_recovery ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.practice_vault_recovery FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE journal_cloud_private.practice_vault_recovery FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION journal_cloud_private.consume_practice_recovery_challenge(
  p_owner uuid, p_device bytea, p_challenge uuid
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $consume$
DECLARE
  deadline timestamptz;
BEGIN
  IF p_owner IS DISTINCT FROM 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24'::uuid
     OR octet_length(p_device) IS DISTINCT FROM 32 OR p_challenge IS NULL THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT e.expires_at INTO deadline
    FROM public.journal_cloud_entitlements e JOIN auth.users u ON u.id = e.user_id
    WHERE e.user_id = p_owner AND u.email = 'test@sifia.app' AND u.email_confirmed_at IS NOT NULL
      AND e.state = 'active' AND e.source_provider = 'revenuecat' AND e.source_environment = 'PRODUCTION'
      AND e.last_verified_at = timestamptz '2000-01-01 00:07:00+00'
      AND NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources s WHERE s.owner_user_id = p_owner)
    FOR UPDATE OF e;
  IF NOT FOUND OR deadline IS NULL OR deadline <= clock_timestamp() THEN RAISE insufficient_privilege; END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    WHERE user_id = p_owner AND key_fingerprint = p_device AND revoked_at IS NULL
      AND prepare_challenge = p_challenge AND prepare_challenge_expires_at > clock_timestamp()
      AND deadline > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
END;
$consume$;

CREATE FUNCTION public.journal_cloud_save_practice_vault_recovery(
  p_owner uuid, p_device bytea, p_challenge uuid, p_vault uuid, p_wrapped bytea, p_digest bytea
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $save$
BEGIN
  PERFORM journal_cloud_private.consume_practice_recovery_challenge(p_owner, p_device, p_challenge);
  IF p_vault IS NULL OR octet_length(p_wrapped) IS DISTINCT FROM 73
     OR octet_length(p_digest) IS DISTINCT FROM 32 THEN RAISE invalid_parameter_value; END IF;
  IF get_byte(p_wrapped, 0) <> 1 THEN RAISE invalid_parameter_value; END IF;
  INSERT INTO journal_cloud_private.practice_vault_recovery(user_id, vault_id, wrapped, key_digest)
    VALUES (p_owner, p_vault, p_wrapped, p_digest) ON CONFLICT (user_id) DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM journal_cloud_private.practice_vault_recovery
    WHERE user_id = p_owner AND vault_id = p_vault AND wrapped = p_wrapped AND key_digest = p_digest) THEN
    RAISE EXCEPTION 'Existing recovery wrapper differs' USING ERRCODE = '23505';
  END IF;
  RETURN p_vault;
END;
$save$;

CREATE FUNCTION public.journal_cloud_read_practice_vault_recovery(
  p_owner uuid, p_device bytea, p_challenge uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $read$
DECLARE
  packet jsonb;
BEGIN
  PERFORM journal_cloud_private.consume_practice_recovery_challenge(p_owner, p_device, p_challenge);
  SELECT jsonb_build_object('vaultId', vault_id, 'wrapped', encode(wrapped,'hex'), 'fingerprint', encode(key_digest,'hex'))
    INTO packet FROM journal_cloud_private.practice_vault_recovery WHERE user_id = p_owner;
  RETURN packet;
END;
$read$;

REVOKE ALL ON FUNCTION journal_cloud_private.consume_practice_recovery_challenge(uuid,bytea,uuid),
  public.journal_cloud_save_practice_vault_recovery(uuid,bytea,uuid,uuid,bytea,bytea),
  public.journal_cloud_read_practice_vault_recovery(uuid,bytea,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_save_practice_vault_recovery(uuid,bytea,uuid,uuid,bytea,bytea),
  public.journal_cloud_read_practice_vault_recovery(uuid,bytea,uuid) TO service_role;

SAVEPOINT recovery_tests;
DO $tests$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  sender constant bytea := extensions.gen_random_bytes(32);
  receiver constant bytea := extensions.gen_random_bytes(32);
  v constant uuid := gen_random_uuid();
  box constant bytea := decode('01','hex') || extensions.gen_random_bytes(72);
  digest constant bytea := extensions.gen_random_bytes(32);
  nonce uuid := gen_random_uuid();
  reader_nonce uuid := gen_random_uuid();
  packet jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('public.journal_cloud_entitlements'::regclass, 'journal_cloud_private.upload_devices'::regclass,
        'journal_cloud_private.practice_vault_recovery'::regclass)) THEN
    RAISE EXCEPTION 'Review custom triggers before testing';
  END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Marked rehearsal account unavailable'; END IF;
  INSERT INTO journal_cloud_private.upload_devices(user_id,key_fingerprint,prepare_challenge,prepare_challenge_expires_at)
    VALUES (qa,sender,nonce,clock_timestamp()+interval '2 minutes'),
           (qa,receiver,reader_nonce,clock_timestamp()+interval '2 minutes');
  IF public.journal_cloud_save_practice_vault_recovery(qa,sender,nonce,v,box,digest) IS DISTINCT FROM v
    THEN RAISE EXCEPTION 'Save check failed'; END IF;
  BEGIN
    PERFORM public.journal_cloud_read_practice_vault_recovery(qa,sender,nonce);
    RAISE EXCEPTION 'Used challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.journal_cloud_read_practice_vault_recovery(gen_random_uuid(),receiver,reader_nonce);
    RAISE EXCEPTION 'Another owner accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  nonce := gen_random_uuid();
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = nonce, prepare_challenge_expires_at = clock_timestamp()+interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = sender;
  BEGIN
    PERFORM public.journal_cloud_save_practice_vault_recovery(qa,sender,nonce,v,box,extensions.gen_random_bytes(32));
    RAISE EXCEPTION 'Conflicting wrapper accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF public.journal_cloud_save_practice_vault_recovery(qa,sender,nonce,v,box,digest) IS DISTINCT FROM v
    THEN RAISE EXCEPTION 'Exact retry failed'; END IF;
  packet := public.journal_cloud_read_practice_vault_recovery(qa,receiver,reader_nonce);
  IF packet IS DISTINCT FROM jsonb_build_object('vaultId',v,'wrapped',encode(box,'hex'),'fingerprint',encode(digest,'hex')) THEN
    RAISE EXCEPTION 'Second device did not receive the same wrapper';
  END IF;
  UPDATE journal_cloud_private.upload_devices SET revoked_at = clock_timestamp(), prepare_challenge = reader_nonce,
    prepare_challenge_expires_at = clock_timestamp()+interval '2 minutes' WHERE user_id = qa AND key_fingerprint = receiver;
  BEGIN
    PERFORM public.journal_cloud_read_practice_vault_recovery(qa,receiver,reader_nonce);
    RAISE EXCEPTION 'Removed device accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$tests$;
ROLLBACK TO SAVEPOINT recovery_tests;
RELEASE SAVEPOINT recovery_tests;

DO $verify$
DECLARE fn regprocedure;
BEGIN
  IF EXISTS (SELECT 1 FROM journal_cloud_private.practice_vault_recovery) THEN RAISE EXCEPTION 'Practice row persisted'; END IF;
  FOREACH fn IN ARRAY ARRAY[
    'public.journal_cloud_save_practice_vault_recovery(uuid,bytea,uuid,uuid,bytea,bytea)'::regprocedure,
    'public.journal_cloud_read_practice_vault_recovery(uuid,bytea,uuid)'::regprocedure] LOOP
    IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
       OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected recovery grants'; END IF;
  END LOOP;
END;
$verify$;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_read_practice_vault_recovery(uuid,bytea,uuid)') IS NOT NULL
   AND to_regprocedure('public.journal_cloud_save_practice_vault_recovery(uuid,bytea,uuid,uuid,bytea,bytea)') IS NOT NULL
  AS practice_vault_recovery_ready;
