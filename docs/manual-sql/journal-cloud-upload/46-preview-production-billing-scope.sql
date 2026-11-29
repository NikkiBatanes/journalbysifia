-- Run manually in siFia Supabase SQL Editor as postgres. Single read-only query.
-- Compare stored Journal Cloud billing records. Return only aggregate counts.
-- A grant without a production source may be a QA fixture. Only report it.
WITH sources AS (
  SELECT owner_user_id, authoritative_active, authoritative_expires_at
  FROM public.journal_cloud_entitlement_sources
  WHERE provider = 'revenuecat' AND environment = 'PRODUCTION'
    AND entitlement_lookup_key = 'journal_cloud'
), grants AS (
  SELECT user_id, state, expires_at
  FROM public.journal_cloud_entitlements
  WHERE source_provider = 'revenuecat' AND source_environment = 'PRODUCTION'
)
SELECT jsonb_build_object(
  'production_source_accounts', count(s.owner_user_id),
  'sources_without_grant', count(*) FILTER (WHERE s.owner_user_id IS NOT NULL AND g.user_id IS NULL),
  'grants_without_source', count(*) FILTER (WHERE s.owner_user_id IS NULL),
  'paired_records_with_different_state_or_expiry', count(*) FILTER (
    WHERE s.owner_user_id IS NOT NULL AND g.user_id IS NOT NULL
      AND (s.authoritative_active IS DISTINCT FROM (g.state = 'active')
        OR s.authoritative_expires_at IS DISTINCT FROM g.expires_at)
  )
) AS production_billing_scope
FROM sources s FULL JOIN grants g ON g.user_id = s.owner_user_id;
