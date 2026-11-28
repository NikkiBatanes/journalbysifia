-- Run the whole file manually in the existing siFia Supabase SQL Editor.
-- In the editor copy, replace the one email placeholder with the dedicated
-- second rehearsal account. The only permanent change is a read-only function.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

DO $guard$
DECLARE
  fixture_email constant text := 'REPLACE_WITH_REHEARSAL_EMAIL';
  fixture_id uuid;
  projection constant regclass := 'public.journal_cloud_entitlements'::regclass;
BEGIN
  IF fixture_email !~ '^journal-recovery-qa-[0-9a-f]{8}@example[.]org$' THEN
    RAISE EXCEPTION 'Use the dedicated synthetic rehearsal account email';
  END IF;
  SELECT id INTO STRICT fixture_id FROM auth.users WHERE email = fixture_email;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = fixture_id) THEN
    RAISE EXCEPTION 'Test account already has a billing projection';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = projection AND relrowsecurity AND relforcerowsecurity)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = projection AND NOT tgisinternal AND tgenabled <> 'D')
    OR EXISTS (
      SELECT 1 FROM (VALUES ('anon'), ('authenticated')) AS client(role_name)
      WHERE has_any_column_privilege(role_name, projection, 'INSERT, UPDATE')
         OR has_table_privilege(role_name, projection, 'DELETE, TRUNCATE')
    ) THEN
    RAISE EXCEPTION 'Entitlement table protections or triggers need review';
  END IF;
  PERFORM set_config('journal_qa.fixture_id', fixture_id::text, true);
END;
$guard$;

CREATE FUNCTION public.journal_cloud_has_upload_entitlement()
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.journal_cloud_entitlements AS e
    WHERE e.user_id = (SELECT auth.uid())
      AND e.state = 'active' AND e.source_provider = 'revenuecat'
      AND e.source_environment = 'PRODUCTION'
      AND (e.expires_at IS NULL OR e.expires_at > pg_catalog.statement_timestamp())
  )
$fn$;
REVOKE ALL ON FUNCTION public.journal_cloud_has_upload_entitlement() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_has_upload_entitlement() TO authenticated;

SAVEPOINT rehearsal;
SELECT set_config('request.jwt.claim.sub', current_setting('journal_qa.fixture_id'), true) IS NOT NULL AS fixture_selected;
SET LOCAL ROLE authenticated;
DO $absent$
BEGIN
  IF public.journal_cloud_has_upload_entitlement() IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'An account without an entitlement passed';
  END IF;
END;
$absent$;
RESET ROLE;

DO $cases$
DECLARE
  scenario record;
  actual boolean;
BEGIN
  FOR scenario IN SELECT * FROM (VALUES
      ('active',   'PRODUCTION', interval '1 hour',  true),
      ('active',   'PRODUCTION', NULL::interval,     true),
      ('active',   'PRODUCTION', interval '0 hours', false),
      ('inactive', 'PRODUCTION', interval '1 hour',  false),
      ('active',   'SANDBOX',    interval '1 hour',  false)
    ) cases(state, environment, remaining, expected)
  LOOP
    INSERT INTO public.journal_cloud_entitlements
      (user_id, state, source_provider, source_environment, expires_at, last_verified_at)
    VALUES (current_setting('journal_qa.fixture_id')::uuid,
      scenario.state::public.journal_cloud_entitlement_state, 'revenuecat',
      scenario.environment, statement_timestamp() + scenario.remaining, statement_timestamp())
    ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state,
      source_environment = EXCLUDED.source_environment, expires_at = EXCLUDED.expires_at;
    SET LOCAL ROLE authenticated;
    actual := public.journal_cloud_has_upload_entitlement();
    RESET ROLE;
    IF actual IS DISTINCT FROM scenario.expected THEN
      RAISE EXCEPTION 'Unexpected entitlement result for % / % / %',
        scenario.state, scenario.environment, scenario.remaining;
    END IF;
  END LOOP;
END;
$cases$;
ROLLBACK TO SAVEPOINT rehearsal;
RELEASE SAVEPOINT rehearsal;

DO $verify$
BEGIN
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = current_setting('journal_qa.fixture_id')::uuid)
    OR has_function_privilege('anon','public.journal_cloud_has_upload_entitlement()','EXECUTE')
    OR NOT has_function_privilege('authenticated','public.journal_cloud_has_upload_entitlement()','EXECUTE') THEN
    RAISE EXCEPTION 'Entitlement gate verification failed';
  END IF;
END;
$verify$;
COMMIT;

SELECT to_regprocedure('public.journal_cloud_has_upload_entitlement()') IS NOT NULL AS upload_eligibility_function_exists;
