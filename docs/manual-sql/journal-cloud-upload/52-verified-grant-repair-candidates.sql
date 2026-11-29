-- Run the whole file manually in siFia Supabase SQL Editor after Step 51.
-- Adds a server-only lookup for on-demand repair. The check reads one page.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_verified_grant_repair_candidates(p_after_owner uuid)
RETURNS TABLE (
  owner_id uuid, source_active boolean, source_expires_at timestamptz,
  grant_active boolean, grant_expires_at timestamptz, source_event_id text, grant_current boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $lookup$
  SELECT c.*, s.last_event_id,
    (g.user_id IS NOT NULL AND g.state::text = CASE WHEN c.source_active THEN 'active' ELSE 'inactive' END
      AND g.expires_at IS NOT DISTINCT FROM s.authoritative_expires_at
      AND g.last_verified_at = s.last_verified_at)
  FROM public.journal_cloud_production_billing_candidates(p_after_owner) c
  JOIN public.journal_cloud_entitlement_sources s
    ON s.owner_user_id = c.owner_id AND s.provider = 'revenuecat' AND s.environment = 'PRODUCTION'
    AND s.entitlement_lookup_key = 'journal_cloud'
  LEFT JOIN public.journal_cloud_entitlements g
    ON g.user_id = c.owner_id AND g.source_provider = s.provider AND g.source_environment = s.environment
  ORDER BY c.owner_id
$lookup$;

REVOKE ALL ON FUNCTION public.journal_cloud_verified_grant_repair_candidates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_verified_grant_repair_candidates(uuid) TO service_role;

DO $check$
DECLARE
  fn regprocedure := 'public.journal_cloud_verified_grant_repair_candidates(uuid)'::regprocedure;
BEGIN
  IF has_function_privilege('anon', fn, 'EXECUTE') OR has_function_privilege('authenticated', fn, 'EXECUTE')
    OR NOT has_function_privilege('service_role', fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected repair lookup permissions';
  END IF;
END;
$check$;
SET LOCAL ROLE service_role;
SELECT true AS verified_grant_repair_lookup_ready, count(*) AS first_page_accounts
FROM public.journal_cloud_verified_grant_repair_candidates(NULL);
COMMIT;
