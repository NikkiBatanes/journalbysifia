-- Run the whole file as postgres in the siFia Supabase SQL Editor.
-- Returns the current caller's verified restore deadline. Test billing rows roll back.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE FUNCTION public.journal_cloud_subscriber_recovery_deadline()
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $deadline$
  SELECT CASE WHEN public.journal_cloud_subscriber_backup_access() = 'recovery_only'
    THEN journal_cloud_private.ordinary_expiry_recovery_deadline((SELECT auth.uid()))
  END
$deadline$;
REVOKE ALL ON FUNCTION public.journal_cloud_subscriber_recovery_deadline()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_subscriber_recovery_deadline() TO authenticated;

SAVEPOINT billing_checks;
DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  observed timestamptz := statement_timestamp();
  paid_end timestamptz := observed + interval '1 month';
  fn regprocedure := 'public.journal_cloud_subscriber_recovery_deadline()'::regprocedure;
BEGIN
  IF has_function_privilege('anon',fn,'EXECUTE') OR NOT has_function_privilege('authenticated',fn,'EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected status permissions'; END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass,'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass,'public.journal_cloud_billing_events'::regclass,
      'public.journal_cloud_webhook_inbox'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN RAISE EXCEPTION 'Review unexpected billing or Auth trigger'; END IF;
  INSERT INTO auth.users(id) VALUES (account);
  PERFORM set_config('request.jwt.claim.sub',account::text,true);
  INSERT INTO public.journal_cloud_entitlements(user_id,state,source_provider,source_environment,last_verified_at)
    VALUES (account,'active','revenuecat','PRODUCTION',observed);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('a',64),'RENEWAL','reconcile',
    'journal_cloud_event','SANDBOX',account,account::text,NULL,observed,true,paid_end,observed);
  IF public.journal_cloud_subscriber_recovery_deadline() IS NOT NULL
    THEN RAISE EXCEPTION 'Practice grant with sandbox evidence accepted'; END IF;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('b',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,paid_end,observed);
  IF public.journal_cloud_subscriber_recovery_deadline() IS NOT NULL
    THEN RAISE EXCEPTION 'Active subscriber received an expiry deadline'; END IF;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-prior',repeat('c',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed,observed);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-expired',repeat('d',64),'EXPIRATION','reconcile',
    'verified_ordinary_expiry','PRODUCTION',account,account::text,NULL,observed,false,observed,observed);
  IF public.journal_cloud_subscriber_recovery_deadline() IS DISTINCT FROM observed + interval '2160 hours'
    THEN RAISE EXCEPTION 'Ordinary recovery window missing'; END IF;
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  IF public.journal_cloud_subscriber_recovery_deadline() IS NOT NULL
    THEN RAISE EXCEPTION 'Status visible across accounts'; END IF;
  PERFORM set_config('request.jwt.claim.sub',account::text,true);
  UPDATE public.journal_cloud_webhook_inbox SET disposition = 'quarantine'
    WHERE external_event_id = account::text || '-expired' AND environment = 'PRODUCTION';
  IF public.journal_cloud_subscriber_recovery_deadline() IS NOT NULL
    THEN RAISE EXCEPTION 'Quarantined event accepted'; END IF;
END;
$checks$;
ROLLBACK TO SAVEPOINT billing_checks;
RELEASE SAVEPOINT billing_checks;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT to_regprocedure('public.journal_cloud_subscriber_recovery_deadline()') IS NOT NULL AS subscriber_recovery_deadline_ready;
