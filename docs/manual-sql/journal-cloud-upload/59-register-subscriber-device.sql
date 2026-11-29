-- Run manually in siFia Supabase SQL Editor as postgres after Step 58.
-- Adds two server-only entry points. All test rows roll back before commit.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE FUNCTION journal_cloud_private.require_subscriber_enrollment(p_owner uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $guard$
BEGIN
  PERFORM journal_cloud_private.lock_first_device_entitlement(p_owner);
  IF journal_cloud_private.subscriber_backup_access(p_owner) IS DISTINCT FROM 'active'
    THEN RAISE insufficient_privilege; END IF;
END;
$guard$;
REVOKE ALL ON FUNCTION journal_cloud_private.require_subscriber_enrollment(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.journal_cloud_begin_subscriber_device(p_owner uuid, p_candidate bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $begin$
BEGIN
  PERFORM journal_cloud_private.require_subscriber_enrollment(p_owner);
  RETURN public.journal_cloud_begin_first_device(p_owner,p_candidate);
END;
$begin$;

CREATE FUNCTION public.journal_cloud_confirm_subscriber_device(p_owner uuid, p_candidate bytea,
  p_challenge uuid, p_vault uuid, p_wrapped bytea, p_digest bytea, p_verifier bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $confirm$
BEGIN
  PERFORM journal_cloud_private.require_subscriber_enrollment(p_owner);
  RETURN public.journal_cloud_confirm_first_device(p_owner,p_candidate,p_challenge,p_vault,p_wrapped,p_digest,p_verifier);
END;
$confirm$;

REVOKE ALL ON FUNCTION public.journal_cloud_begin_subscriber_device(uuid,bytea),
  public.journal_cloud_confirm_subscriber_device(uuid,bytea,uuid,uuid,bytea,bytea,bytea)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_begin_subscriber_device(uuid,bytea),
  public.journal_cloud_confirm_subscriber_device(uuid,bytea,uuid,uuid,bytea,bytea,bytea) TO service_role;

SAVEPOINT registration_checks;
DO $test$
DECLARE
  account uuid := gen_random_uuid();
  phone bytea := extensions.gen_random_bytes(32);
  vault uuid := gen_random_uuid();
  box bytea := decode('01','hex') || extensions.gen_random_bytes(72);
  digest bytea := extensions.gen_random_bytes(32);
  verifier bytea := extensions.gen_random_bytes(32);
  challenge uuid;
  observed timestamptz := statement_timestamp();
  fn regprocedure;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.journal_cloud_begin_subscriber_device(uuid,bytea)'::regprocedure,
    'public.journal_cloud_confirm_subscriber_device(uuid,bytea,uuid,uuid,bytea,bytea,bytea)'::regprocedure] LOOP
    IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
      OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected registration permissions'; END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass, 'journal_cloud_private.first_device_challenges'::regclass, 'journal_cloud_private.upload_devices'::regclass, 'journal_cloud_private.vaults'::regclass,'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass,'public.journal_cloud_billing_events'::regclass,
      'public.journal_cloud_webhook_inbox'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN RAISE EXCEPTION 'Review unexpected billing or Auth trigger'; END IF;
  INSERT INTO auth.users(id) VALUES (account);
  INSERT INTO public.journal_cloud_entitlements(user_id,state,source_provider,source_environment,last_verified_at)
    VALUES (account,'active','revenuecat','PRODUCTION',observed);
  BEGIN
    PERFORM public.journal_cloud_begin_subscriber_device(account,phone);
    RAISE EXCEPTION 'Unverified grant accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('e',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed + interval '1 month',observed);
  challenge := public.journal_cloud_begin_subscriber_device(account,phone);
  IF challenge IS NULL OR public.journal_cloud_begin_subscriber_device(account,phone) IS DISTINCT FROM challenge
    THEN RAISE EXCEPTION 'Subscriber challenge retry failed'; END IF;

  -- Change only this fixture's billing state between the two registration requests.
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-prior',repeat('a',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed,observed);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-expired',repeat('b',64),'EXPIRATION','reconcile',
    'verified_ordinary_expiry','PRODUCTION',account,account::text,NULL,observed,false,observed,observed);
  IF journal_cloud_private.subscriber_backup_access(account) IS DISTINCT FROM 'recovery_only'
    THEN RAISE EXCEPTION 'Fixture did not enter the recovery window'; END IF;
  BEGIN
    PERFORM public.journal_cloud_confirm_subscriber_device(account,phone,challenge,vault,box,digest,verifier);
    RAISE EXCEPTION 'New vault accepted after expiry';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-resumed',repeat('c',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed + interval '1 month',observed);
  IF public.journal_cloud_confirm_subscriber_device(account,phone,challenge,vault,box,digest,verifier) IS DISTINCT FROM vault
    THEN RAISE EXCEPTION 'Subscriber registration failed'; END IF;
  IF public.journal_cloud_confirm_subscriber_device(account,phone,challenge,vault,box,digest,verifier) IS DISTINCT FROM vault
    THEN RAISE EXCEPTION 'Subscriber confirmation retry failed'; END IF;
END;
$test$;
ROLLBACK TO SAVEPOINT registration_checks;
RELEASE SAVEPOINT registration_checks;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_confirm_subscriber_device(uuid,bytea,uuid,uuid,bytea,bytea,bytea)') IS NOT NULL
  AS subscriber_first_device_ready;
