-- Run once manually as postgres in siFia Supabase SQL Editor.
-- Installs a server-only, read-only lookup for production billing recovery.
-- The verification returns one summary. It does not contact RevenueCat.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_production_billing_candidates(p_after_owner uuid)
RETURNS TABLE (
  owner_id uuid, source_active boolean, source_expires_at timestamptz,
  grant_active boolean, grant_expires_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $lookup$
  SELECT s.owner_user_id, s.authoritative_active, s.authoritative_expires_at,
    (g.state = 'active'), g.expires_at
  FROM public.journal_cloud_entitlement_sources s
  LEFT JOIN public.journal_cloud_entitlements g
    ON g.user_id = s.owner_user_id AND g.source_provider = s.provider
    AND g.source_environment = s.environment
  WHERE s.provider = 'revenuecat' AND s.environment = 'PRODUCTION'
    AND s.entitlement_lookup_key = 'journal_cloud'
    AND (p_after_owner IS NULL OR s.owner_user_id > p_after_owner)
  ORDER BY s.owner_user_id
  LIMIT 25
$lookup$;

REVOKE ALL ON FUNCTION public.journal_cloud_production_billing_candidates(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_production_billing_candidates(uuid) TO service_role;

DO $verify$
DECLARE
  fn regprocedure := 'public.journal_cloud_production_billing_candidates(uuid)'::regprocedure;
BEGIN
  IF has_function_privilege('anon', fn, 'EXECUTE')
    OR has_function_privilege('authenticated', fn, 'EXECUTE')
    OR NOT has_function_privilege('service_role', fn, 'EXECUTE')
  THEN RAISE EXCEPTION 'Unexpected access to production billing lookup'; END IF;
END;
$verify$;

SET LOCAL ROLE service_role;
SELECT jsonb_build_object(
  'production_billing_lookup_ready', true,
  'first_page_accounts', count(*)
) AS production_billing_lookup
FROM public.journal_cloud_production_billing_candidates(NULL::uuid);
COMMIT;
