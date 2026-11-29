-- Run manually in the siFia Supabase SQL Editor. This installs a server-only,
-- read-only lookup for the two confirmed store testers with closed QA fixtures.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_sandbox_recovery_accounts()
RETURNS TABLE (owner_id uuid, sandbox_active boolean, sandbox_expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $lookup$
  SELECT u.id, s.authoritative_active, s.authoritative_expires_at
  FROM (VALUES
    ('journal-first-device-qa-26@example.org', timestamptz '2000-01-01 00:27:00+00'),
    ('journal-first-android-qa-31@example.org', timestamptz '2000-01-01 00:31:00+00')
  ) AS qa(email, marker)
  JOIN auth.users u ON u.email = qa.email AND u.email_confirmed_at IS NOT NULL
  JOIN public.journal_cloud_entitlements e ON e.user_id = u.id
    AND e.source_provider = 'revenuecat' AND e.source_environment = 'PRODUCTION'
    AND e.last_verified_at = qa.marker AND e.expires_at <= statement_timestamp()
  LEFT JOIN public.journal_cloud_entitlement_sources s ON s.owner_user_id = u.id
    AND s.environment = 'SANDBOX' AND s.provider = 'revenuecat'
    AND s.entitlement_lookup_key = 'journal_cloud'
$lookup$;
REVOKE ALL ON FUNCTION public.journal_cloud_sandbox_recovery_accounts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_sandbox_recovery_accounts() TO service_role;

DO $verify$
BEGIN
  IF has_function_privilege('anon','public.journal_cloud_sandbox_recovery_accounts()','EXECUTE')
    OR has_function_privilege('authenticated','public.journal_cloud_sandbox_recovery_accounts()','EXECUTE')
    OR NOT has_function_privilege('service_role','public.journal_cloud_sandbox_recovery_accounts()','EXECUTE')
    OR (SELECT count(DISTINCT owner_id) FROM public.journal_cloud_sandbox_recovery_accounts()) <> 2
  THEN RAISE EXCEPTION 'Review the two closed test fixtures and function permissions'; END IF;
END;
$verify$;
COMMIT;
SELECT count(DISTINCT owner_id) = 2 AS sandbox_recovery_accounts_ready
FROM public.journal_cloud_sandbox_recovery_accounts();
