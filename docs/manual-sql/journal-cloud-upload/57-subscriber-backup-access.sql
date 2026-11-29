-- Run the full file once as postgres in the siFia Supabase SQL Editor.
-- Adds a read-only account status for the Journal client. The checks use one
-- random loginless account and roll back its rows before committing the function.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE FUNCTION public.journal_cloud_subscriber_backup_access()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $access$
  SELECT coalesce((
    SELECT CASE
      WHEN e.state = 'active' AND s.authoritative_active
        AND (e.expires_at IS NULL OR e.expires_at > statement_timestamp()) THEN 'active'
      WHEN e.state = 'inactive' AND NOT s.authoritative_active AND
        journal_cloud_private.ordinary_expiry_recovery_deadline(e.user_id) > statement_timestamp()
        THEN 'recovery_only'
      ELSE 'inactive' END
    FROM public.journal_cloud_entitlements e
    JOIN public.journal_cloud_entitlement_sources s ON s.owner_user_id = e.user_id
      AND s.provider = e.source_provider AND s.environment = e.source_environment
      AND s.last_verified_at = e.last_verified_at
      AND s.authoritative_expires_at IS NOT DISTINCT FROM e.expires_at
    JOIN public.journal_cloud_billing_events b ON b.provider = s.provider AND b.environment = s.environment
      AND b.external_event_id = s.last_event_id AND b.owner_user_id = e.user_id
      AND b.processed_at = s.last_verified_at AND b.authoritative_active = s.authoritative_active
      AND b.authoritative_expires_at IS NOT DISTINCT FROM s.authoritative_expires_at
    JOIN public.journal_cloud_webhook_inbox i ON i.provider = b.provider AND i.environment = b.environment
      AND i.external_event_id = b.external_event_id
    WHERE e.user_id = (SELECT auth.uid()) AND e.source_provider = 'revenuecat'
      AND e.source_environment = 'PRODUCTION' AND s.external_customer_id = e.user_id::text
      AND s.entitlement_lookup_key = 'journal_cloud'
      AND b.disposition = 'reconcile' AND i.disposition = 'reconcile'
      AND i.payload_sha256 = b.payload_sha256 AND i.processed_at = b.processed_at
  ), 'inactive')
$access$;
REVOKE ALL ON FUNCTION public.journal_cloud_subscriber_backup_access() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_subscriber_backup_access() TO authenticated;

SAVEPOINT billing_checks;
DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  observed timestamptz := statement_timestamp();
  paid_end timestamptz := observed + interval '1 month';
  fn regprocedure := 'public.journal_cloud_subscriber_backup_access()'::regprocedure;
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
  IF public.journal_cloud_subscriber_backup_access() IS DISTINCT FROM 'inactive'
    THEN RAISE EXCEPTION 'Practice grant with sandbox evidence accepted'; END IF;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('b',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,paid_end,observed);
  IF public.journal_cloud_subscriber_backup_access() IS DISTINCT FROM 'active'
    THEN RAISE EXCEPTION 'Verified subscriber missing'; END IF;
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  IF public.journal_cloud_subscriber_backup_access() IS DISTINCT FROM 'inactive'
    THEN RAISE EXCEPTION 'Status visible across accounts'; END IF;
  PERFORM set_config('request.jwt.claim.sub',account::text,true);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-prior',repeat('c',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed,observed);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-expired',repeat('d',64),'EXPIRATION','reconcile',
    'verified_ordinary_expiry','PRODUCTION',account,account::text,NULL,observed,false,observed,observed);
  IF public.journal_cloud_subscriber_backup_access() IS DISTINCT FROM 'recovery_only'
    THEN RAISE EXCEPTION 'Ordinary recovery window missing'; END IF;
  UPDATE public.journal_cloud_webhook_inbox SET disposition = 'quarantine'
    WHERE external_event_id = account::text || '-expired' AND environment = 'PRODUCTION';
  IF public.journal_cloud_subscriber_backup_access() IS DISTINCT FROM 'inactive'
    THEN RAISE EXCEPTION 'Quarantined event accepted'; END IF;
END;
$checks$;
ROLLBACK TO SAVEPOINT billing_checks;
RELEASE SAVEPOINT billing_checks;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_subscriber_backup_access()') IS NOT NULL AS subscriber_backup_access_ready;
