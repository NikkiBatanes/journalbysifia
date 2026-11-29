-- Run the whole file manually in the siFia Supabase SQL Editor as postgres.
-- Reports quota charged to the signed-in subscriber, including pending reservations.
-- The permission and accounting checks use a loginless account and roll back its rows.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE FUNCTION public.journal_cloud_subscriber_storage_usage()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $usage$
  SELECT jsonb_build_object('allocated_bytes', coalesce(q.allocated_bytes, 0),
                            'limit_bytes', e.storage_limit_bytes)
    FROM public.journal_cloud_entitlements e
    LEFT JOIN journal_cloud_private.quota_accounts q ON q.user_id = e.user_id
    WHERE e.user_id = (SELECT auth.uid())
      AND (SELECT public.journal_cloud_subscriber_backup_access()) = 'active'
$usage$;
REVOKE ALL ON FUNCTION public.journal_cloud_subscriber_storage_usage() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_subscriber_storage_usage() TO authenticated;

SAVEPOINT usage_checks;
DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  observed timestamptz := statement_timestamp();
  fn regprocedure := 'public.journal_cloud_subscriber_storage_usage()'::regprocedure;
BEGIN
  IF has_function_privilege('anon',fn,'EXECUTE') OR NOT has_function_privilege('authenticated',fn,'EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected storage usage permissions'; END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass,'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass,'public.journal_cloud_billing_events'::regclass,
      'public.journal_cloud_webhook_inbox'::regclass,'journal_cloud_private.quota_accounts'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN RAISE EXCEPTION 'Review unexpected billing or Auth trigger'; END IF;
  INSERT INTO auth.users(id) VALUES (account);
  PERFORM set_config('request.jwt.claim.sub',account::text,true);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('a',64),'RENEWAL','reconcile',
    'journal_cloud_event','SANDBOX',account,account::text,NULL,observed,true,observed + interval '1 month',observed);
  IF public.journal_cloud_subscriber_storage_usage() IS NOT NULL THEN RAISE EXCEPTION 'Sandbox quota exposed'; END IF;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('b',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed + interval '1 month',observed);
  IF public.journal_cloud_subscriber_storage_usage() IS DISTINCT FROM '{"allocated_bytes":0,"limit_bytes":5368709120}'::jsonb
    THEN RAISE EXCEPTION 'New vault quota incorrect'; END IF;
  INSERT INTO journal_cloud_private.quota_accounts(user_id,allocated_bytes) VALUES (account,1048576);
  IF public.journal_cloud_subscriber_storage_usage() IS DISTINCT FROM '{"allocated_bytes":1048576,"limit_bytes":5368709120}'::jsonb
    THEN RAISE EXCEPTION 'Allocated vault bytes incorrect'; END IF;
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  IF public.journal_cloud_subscriber_storage_usage() IS NOT NULL THEN RAISE EXCEPTION 'Quota visible across accounts'; END IF;
END;
$checks$;
ROLLBACK TO SAVEPOINT usage_checks;
RELEASE SAVEPOINT usage_checks;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT to_regprocedure('public.journal_cloud_subscriber_storage_usage()') IS NOT NULL AS subscriber_storage_usage_ready;
