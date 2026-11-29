-- Run the entire file once in the siFia Supabase SQL Editor as postgres.
-- Adds a server-only, rate-limited first-purchase recovery path. Production only.
-- The synthetic Auth account, access records and audit entries roll back before commit.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE TABLE journal_cloud_private.first_purchase_checks (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  check_id uuid NOT NULL,
  claimed_at timestamptz NOT NULL
);
ALTER TABLE journal_cloud_private.first_purchase_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.first_purchase_checks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON journal_cloud_private.first_purchase_checks FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.journal_cloud_begin_first_purchase_check(p_owner uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $begin_check$
DECLARE
  ticket uuid := gen_random_uuid();
BEGIN
  IF EXISTS (SELECT FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = p_owner AND environment = 'PRODUCTION')
    OR EXISTS (SELECT FROM public.journal_cloud_entitlements WHERE user_id = p_owner)
    THEN RETURN jsonb_build_object('status','existing_records'); END IF;
  INSERT INTO journal_cloud_private.first_purchase_checks AS c VALUES (p_owner,ticket,clock_timestamp())
  ON CONFLICT (owner_id) DO UPDATE SET check_id = EXCLUDED.check_id, claimed_at = EXCLUDED.claimed_at
  WHERE c.claimed_at <= EXCLUDED.claimed_at - interval '1 minute';
  IF NOT FOUND THEN RETURN jsonb_build_object('status','retry_later'); END IF;
  RETURN jsonb_build_object('status','check_provider','ticket',ticket);
END;
$begin_check$;

CREATE FUNCTION public.journal_cloud_finish_first_purchase_check(
  p_owner uuid, p_ticket uuid, p_expires_at timestamptz, p_evidence_sha256 text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $finish_check$
DECLARE
  observed_at timestamptz;
  event_id text := 'first-purchase-restore-' || p_ticket::text;
  result jsonb;
BEGIN
  SELECT claimed_at INTO observed_at FROM journal_cloud_private.first_purchase_checks
    WHERE owner_id = p_owner AND check_id = p_ticket FOR UPDATE;
  IF NOT FOUND OR observed_at <= clock_timestamp() - interval '1 minute'
    THEN RETURN 'retry_later'; END IF;
  IF p_expires_at IS NULL OR NOT isfinite(p_expires_at) OR p_expires_at <= clock_timestamp()
    OR p_evidence_sha256 IS NULL OR p_evidence_sha256 !~ '^[0-9a-f]{64}$'
    THEN RAISE EXCEPTION 'Expected current verified subscription evidence'; END IF;

  -- Reserve both previously absent records before invoking the ordinary billing
  -- writer. If a webhook won either insert, undo our inserts in this block.
  BEGIN
    INSERT INTO public.journal_cloud_entitlement_sources
      (provider,environment,external_customer_id,owner_user_id,entitlement_lookup_key,
       authoritative_active,authoritative_expires_at,last_event_id,last_verified_at)
    VALUES ('revenuecat','PRODUCTION',p_owner::text,p_owner,'journal_cloud',true,p_expires_at,event_id,observed_at)
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN 'existing_records'; END IF;
    INSERT INTO public.journal_cloud_entitlements
      (user_id,state,source_provider,source_environment,expires_at,last_verified_at)
    VALUES (p_owner,'active','revenuecat','PRODUCTION',p_expires_at,observed_at)
    ON CONFLICT (user_id) DO NOTHING;
    IF NOT FOUND THEN RAISE SQLSTATE 'JCF01' USING MESSAGE = 'Access record already exists'; END IF;
    result := public.reconcile_journal_cloud_entitlement(event_id,p_evidence_sha256,'FIRST_PURCHASE_RESTORE',
      'reconcile','independent_provider_lookup','PRODUCTION',p_owner,p_owner::text,NULL,NULL,true,p_expires_at,observed_at);
    IF result->>'status' IS DISTINCT FROM 'reconciled' THEN RAISE EXCEPTION 'Restore evidence could not be recorded'; END IF;
  EXCEPTION WHEN SQLSTATE 'JCF01' THEN RETURN 'existing_records';
  END;
  RETURN 'recovered';
END;
$finish_check$;

REVOKE ALL ON FUNCTION public.journal_cloud_begin_first_purchase_check(uuid),
  public.journal_cloud_finish_first_purchase_check(uuid,uuid,timestamptz,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_begin_first_purchase_check(uuid),
  public.journal_cloud_finish_first_purchase_check(uuid,uuid,timestamptz,text) TO service_role;

SAVEPOINT first_purchase_test;
DO $test$
DECLARE
  qa uuid := gen_random_uuid();
  fn regprocedure;
  ticket uuid;
  expiry timestamptz := now() + interval '1 day';
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.journal_cloud_begin_first_purchase_check(uuid)'::regprocedure,
    'public.journal_cloud_finish_first_purchase_check(uuid,uuid,timestamptz,text)'::regprocedure] LOOP
    IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
      OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected function access'; END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass,'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass,'public.journal_cloud_billing_events'::regclass,
      'public.journal_cloud_webhook_inbox'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN RAISE EXCEPTION 'Review unexpected billing or Auth trigger'; END IF;
  INSERT INTO auth.users(id) VALUES (qa);
  ticket := (public.journal_cloud_begin_first_purchase_check(qa)->>'ticket')::uuid;
  IF ticket IS NULL OR public.journal_cloud_begin_first_purchase_check(qa)->>'status' IS DISTINCT FROM 'retry_later'
    OR public.journal_cloud_finish_first_purchase_check(qa,gen_random_uuid(),expiry,repeat('a',64)) <> 'retry_later'
    THEN RAISE EXCEPTION 'Ticket check failed'; END IF;
  INSERT INTO public.journal_cloud_entitlements (user_id,state,source_provider,source_environment,last_verified_at)
    VALUES (qa,'inactive','revenuecat','PRODUCTION',now());
  IF public.journal_cloud_finish_first_purchase_check(qa,ticket,expiry,repeat('a',64)) <> 'existing_records'
    OR EXISTS (SELECT FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    THEN RAISE EXCEPTION 'Partial restore on grant conflict'; END IF;
  DELETE FROM public.journal_cloud_entitlements WHERE user_id = qa;
  IF public.journal_cloud_finish_first_purchase_check(qa,ticket,expiry,repeat('a',64)) <> 'recovered'
    THEN RAISE EXCEPTION 'Recovery failed'; END IF;
  IF public.journal_cloud_restore_verified_grant(qa,'first-purchase-restore-' || ticket::text) <> 'matched'
    OR public.journal_cloud_finish_first_purchase_check(qa,ticket,expiry,repeat('a',64)) <> 'existing_records'
    OR public.journal_cloud_begin_first_purchase_check(qa)->>'status' IS DISTINCT FROM 'existing_records'
    THEN RAISE EXCEPTION 'Audit evidence or retry check failed'; END IF;
END;
$test$;
ROLLBACK TO SAVEPOINT first_purchase_test;
RELEASE SAVEPOINT first_purchase_test;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_finish_first_purchase_check(uuid,uuid,timestamptz,text)') IS NOT NULL
  AS first_purchase_recovery_ready;
