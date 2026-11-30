-- Run the whole file once as postgres in siFia Supabase SQL Editor.
-- Adds subscriber replacement-phone registration. Sample rows roll back.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE TABLE journal_cloud_private.replacement_challenges (
  user_id uuid PRIMARY KEY REFERENCES journal_cloud_private.vaults(user_id) ON DELETE CASCADE,
  candidate bytea NOT NULL CHECK (octet_length(candidate) = 32),
  nonce uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE journal_cloud_private.replacement_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.replacement_challenges FORCE ROW LEVEL SECURITY;
REVOKE ALL ON journal_cloud_private.replacement_challenges FROM PUBLIC, anon, authenticated, service_role;

-- The edge service authenticates the owner. On confirmation it verifies both
-- signatures over the owner, project, vault, nonce and replacement public key.
CREATE FUNCTION public.journal_cloud_replace_subscriber_device(
  p_owner uuid, p_candidate bytea, p_challenge uuid, p_vault uuid, p_verifier bytea
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $recover$
DECLARE
  vault journal_cloud_private.vaults%ROWTYPE;
  pending journal_cloud_private.replacement_challenges%ROWTYPE;
BEGIN
  IF octet_length(p_candidate) IS DISTINCT FROM 32 THEN RAISE invalid_parameter_value; END IF;
  PERFORM 1 FROM public.journal_cloud_entitlements WHERE user_id = p_owner FOR UPDATE;
  IF NOT FOUND OR coalesce(journal_cloud_private.subscriber_backup_access(p_owner),'inactive')
    NOT IN ('active','recovery_only') THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO vault FROM journal_cloud_private.vaults WHERE user_id = p_owner;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  PERFORM 1 FROM journal_cloud_private.upload_devices WHERE user_id = p_owner
    AND key_fingerprint = p_candidate AND revoked_at IS NOT NULL;
  IF FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO pending FROM journal_cloud_private.replacement_challenges WHERE user_id = p_owner;
  IF p_challenge IS NULL THEN
    IF p_vault IS NOT NULL OR p_verifier IS NOT NULL THEN RAISE invalid_parameter_value; END IF;
    IF pending.expires_at > clock_timestamp() THEN
      IF pending.candidate <> p_candidate THEN RAISE insufficient_privilege; END IF;
    ELSE
      INSERT INTO journal_cloud_private.replacement_challenges(user_id,candidate,nonce,expires_at)
      VALUES (p_owner,p_candidate,gen_random_uuid(),clock_timestamp() + interval '2 minutes')
      ON CONFLICT (user_id) DO UPDATE SET candidate = excluded.candidate,
        nonce = excluded.nonce, expires_at = excluded.expires_at RETURNING * INTO pending;
    END IF;
    RETURN jsonb_build_object('challengeId',pending.nonce,'vaultId',vault.vault_id);
  END IF;

  IF pending.nonce IS DISTINCT FROM p_challenge OR pending.candidate IS DISTINCT FROM p_candidate
    OR pending.expires_at <= clock_timestamp() OR vault.vault_id IS DISTINCT FROM p_vault
    OR vault.recovery_verifier IS DISTINCT FROM p_verifier THEN RAISE insufficient_privilege; END IF;

  -- A repeated confirmation can recover the same envelope after a lost response.
  INSERT INTO journal_cloud_private.upload_devices(user_id,key_fingerprint) VALUES (p_owner,p_candidate)
    ON CONFLICT (user_id,key_fingerprint) DO NOTHING;
  PERFORM 1 FROM journal_cloud_private.upload_devices WHERE user_id = p_owner
    AND key_fingerprint = p_candidate AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  RETURN jsonb_build_object('vaultId',vault.vault_id,'wrapped',encode(vault.wrapped,'hex'),
    'fingerprint',encode(vault.key_digest,'hex'));
END;
$recover$;
REVOKE ALL ON FUNCTION public.journal_cloud_replace_subscriber_device(uuid,bytea,uuid,uuid,bytea)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_replace_subscriber_device(uuid,bytea,uuid,uuid,bytea) TO service_role;

SAVEPOINT sample;
DO $test$
DECLARE
  account uuid := gen_random_uuid();
  original bytea := extensions.gen_random_bytes(32);
  candidate bytea := extensions.gen_random_bytes(32);
  vault uuid := gen_random_uuid();
  box bytea := decode('01','hex') || extensions.gen_random_bytes(72);
  digest bytea := extensions.gen_random_bytes(32);
  verifier bytea := extensions.gen_random_bytes(32);
  observed timestamptz := statement_timestamp();
  nonce uuid;
  wrapper jsonb;
  fn regprocedure := 'public.journal_cloud_replace_subscriber_device(uuid,bytea,uuid,uuid,bytea)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
    OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected replacement permissions'; END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass, 'journal_cloud_private.first_device_challenges'::regclass, 'journal_cloud_private.upload_devices'::regclass, 'journal_cloud_private.vaults'::regclass,'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass,'public.journal_cloud_billing_events'::regclass,
      'public.journal_cloud_webhook_inbox'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN RAISE EXCEPTION 'Review unexpected billing or Auth trigger'; END IF;
  INSERT INTO auth.users(id) VALUES (account);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('e',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed + interval '1 month',observed);
  nonce := public.journal_cloud_begin_subscriber_device(account,original);
  PERFORM public.journal_cloud_confirm_subscriber_device(account,original,nonce,vault,box,digest,verifier);
  wrapper := public.journal_cloud_replace_subscriber_device(account,candidate,NULL,NULL,NULL);
  nonce := (wrapper->>'challengeId')::uuid;
  IF nonce IS NULL OR wrapper IS DISTINCT FROM jsonb_build_object('challengeId',nonce,'vaultId',vault)
    OR public.journal_cloud_replace_subscriber_device(account,candidate,NULL,NULL,NULL) IS DISTINCT FROM wrapper
    THEN RAISE EXCEPTION 'Invalid replacement challenge or retry'; END IF;
  BEGIN
    PERFORM public.journal_cloud_replace_subscriber_device(account,candidate,nonce,vault,digest);
    RAISE EXCEPTION 'Unregistered recovery verifier accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF EXISTS (SELECT FROM journal_cloud_private.upload_devices WHERE user_id=account AND key_fingerprint=candidate)
    THEN RAISE EXCEPTION 'Premature enrollment'; END IF;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-prior',repeat('a',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed,observed);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-expired',repeat('b',64),'EXPIRATION','reconcile',
    'verified_ordinary_expiry','PRODUCTION',account,account::text,NULL,observed,false,observed,observed);
  IF journal_cloud_private.subscriber_backup_access(account) IS DISTINCT FROM 'recovery_only'
    THEN RAISE EXCEPTION 'Fixture recovery period missing'; END IF;
  wrapper := jsonb_build_object('vaultId',vault,'wrapped',encode(box,'hex'),'fingerprint',encode(digest,'hex'));
  IF public.journal_cloud_replace_subscriber_device(account,candidate,nonce,vault,verifier) IS DISTINCT FROM wrapper
    THEN RAISE EXCEPTION 'Replacement failed to recover original envelope'; END IF;
  IF public.journal_cloud_replace_subscriber_device(account,candidate,nonce,vault,verifier) IS DISTINCT FROM wrapper
    THEN RAISE EXCEPTION 'Confirmation retry failed'; END IF;
  UPDATE journal_cloud_private.replacement_challenges SET expires_at = observed WHERE user_id=account;
  BEGIN
    PERFORM public.journal_cloud_replace_subscriber_device(account,candidate,nonce,vault,verifier);
    RAISE EXCEPTION 'Expired challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  nonce := (public.journal_cloud_replace_subscriber_device(account,candidate,NULL,NULL,NULL)->>'challengeId')::uuid;
  UPDATE journal_cloud_private.upload_devices SET revoked_at = observed WHERE user_id=account AND key_fingerprint=candidate;
  BEGIN
    PERFORM public.journal_cloud_replace_subscriber_device(account,candidate,nonce,vault,verifier);
    RAISE EXCEPTION 'Revoked phone accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  DELETE FROM public.journal_cloud_entitlements WHERE user_id=account;
  BEGIN
    PERFORM public.journal_cloud_replace_subscriber_device(account,original,NULL,NULL,NULL);
    RAISE EXCEPTION 'Replacement accepted without billing access';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$test$;
ROLLBACK TO SAVEPOINT sample;
RELEASE SAVEPOINT sample;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_replace_subscriber_device(uuid,bytea,uuid,uuid,bytea)') IS NOT NULL
  AS subscriber_replacement_device_ready;
