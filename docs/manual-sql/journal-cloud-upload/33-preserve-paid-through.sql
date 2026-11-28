-- Run once as postgres in the siFia Supabase SQL Editor.
-- Keep the last end date verified while a production Journal Cloud subscription
-- gave access. Billing reconciliation can legitimately clear its current expiry.
-- This field is evidence for ordinary expiry, never authorization on its own.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $guard$
DECLARE
  source_table constant regclass := 'public.journal_cloud_entitlement_sources'::regclass;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                 WHERE oid = source_table AND relrowsecurity AND relforcerowsecurity)
    OR has_any_column_privilege('authenticated', source_table, 'SELECT,INSERT,UPDATE')
    OR has_any_column_privilege('anon', source_table, 'SELECT,INSERT,UPDATE')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
               WHERE tgrelid = source_table AND NOT tgisinternal AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'Unexpected billing source access or trigger; check whether Step 33 already ran';
  END IF;
END;
$guard$;

ALTER TABLE public.journal_cloud_entitlement_sources
  ADD COLUMN last_verified_access_end_at timestamptz;

CREATE FUNCTION journal_cloud_private.remember_verified_access_end()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $remember$
BEGIN
  IF NEW.environment <> 'PRODUCTION' OR NEW.provider <> 'revenuecat'
    OR NEW.entitlement_lookup_key <> 'journal_cloud' THEN
    NEW.last_verified_access_end_at := NULL;
  ELSIF NEW.authoritative_active THEN
    NEW.last_verified_access_end_at := NEW.authoritative_expires_at;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.last_verified_access_end_at := NULL;
  ELSIF OLD.authoritative_active THEN
    -- Covers a previously active row created before this column existed.
    NEW.last_verified_access_end_at := OLD.authoritative_expires_at;
  ELSE
    NEW.last_verified_access_end_at := OLD.last_verified_access_end_at;
  END IF;
  RETURN NEW;
END;
$remember$;
REVOKE ALL ON FUNCTION journal_cloud_private.remember_verified_access_end()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER remember_verified_access_end
  BEFORE INSERT OR UPDATE ON public.journal_cloud_entitlement_sources
  FOR EACH ROW EXECUTE FUNCTION journal_cloud_private.remember_verified_access_end();

-- Exercise the deployed reconciliation entry point against a transient loginless
-- identity. The fixture and its billing events are rolled back together.
SAVEPOINT synthetic_billing;
DO $check$
DECLARE
  account constant uuid := gen_random_uuid();
  origin constant timestamptz := timestamptz '2026-01-01 00:00:00+00';
  item record;
  actual timestamptz;
  current_access boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass, 'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_webhook_inbox'::regclass, 'public.journal_cloud_billing_events'::regclass)) THEN
    RAISE EXCEPTION 'Unexpected trigger on a fixture table; review before running';
  END IF;
  INSERT INTO auth.users(id) VALUES (account);
  -- Columns: environment, active, verified end (days), reconciliation order,
  -- expected stored end (days), expected current access.
  FOR item IN SELECT * FROM (VALUES
    (1, 'SANDBOX', true, 20, 1, NULL::integer, true),
    (2, 'PRODUCTION', false, NULL, 2, NULL, false),
    (3, 'PRODUCTION', true, 30, 3, 30, true),
    (4, 'PRODUCTION', false, NULL, 4, 30, false),
    (5, 'PRODUCTION', false, NULL, 5, 30, false),
    (6, 'PRODUCTION', true, 80, 3, 30, false),
    (7, 'PRODUCTION', true, 60, 7, 60, true),
    (8, 'PRODUCTION', true, NULL, 8, NULL, true)
  ) AS cases(seq, env, active, end_days, verified_order, expected_days, expected_access) ORDER BY seq LOOP
    PERFORM public.reconcile_journal_cloud_entitlement(
      account::text || '-' || item.seq, repeat('a',64), 'SYNTHETIC', 'reconcile',
      'journal_cloud_event', item.env, account, account::text, 'journal_cloud:monthly',
      origin, item.active, origin + item.end_days * interval '1 day',
      origin + item.verified_order * interval '1 minute');
    SELECT s.last_verified_access_end_at, s.authoritative_active INTO STRICT actual, current_access
      FROM public.journal_cloud_entitlement_sources s
      WHERE s.owner_user_id = account AND s.environment = item.env;
    IF actual IS DISTINCT FROM (origin + item.expected_days * interval '1 day')
      OR current_access IS DISTINCT FROM item.expected_access THEN
      RAISE EXCEPTION 'Unexpected billing history in case %', item.seq;
    END IF;
  END LOOP;
END;
$check$;
ROLLBACK TO SAVEPOINT synthetic_billing;
RELEASE SAVEPOINT synthetic_billing;
COMMIT;

SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
  WHERE tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
    AND tgname = 'remember_verified_access_end' AND tgenabled = 'O'
    AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure)
  AS verified_paid_through_recording_ready;
