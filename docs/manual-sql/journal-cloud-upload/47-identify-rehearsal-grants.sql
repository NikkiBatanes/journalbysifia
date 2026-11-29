-- Run manually in the siFia Supabase SQL Editor as postgres. One SELECT.
-- Compare the three known rehearsal identities and their original markers
-- with grants missing a production source. Return counts only.
WITH fixture(email, marker) AS (
  VALUES
    ('test@sifia.app', timestamptz '2000-01-01 00:07:00+00'),
    ('journal-first-device-qa-26@example.org', timestamptz '2000-01-01 00:27:00+00'),
    ('journal-first-android-qa-31@example.org', timestamptz '2000-01-01 00:31:00+00')
), known AS (
  SELECT u.id, f.marker
  FROM fixture f JOIN auth.users u ON u.email = f.email
  WHERE u.email_confirmed_at IS NOT NULL
), reviewed AS (
  SELECT k.marker,
    e.state = 'active' AND (e.expires_at IS NULL OR e.expires_at > statement_timestamp()) AS can_upload
  FROM public.journal_cloud_entitlements e
  LEFT JOIN known k ON k.id = e.user_id AND k.marker = e.last_verified_at
  WHERE e.source_provider = 'revenuecat' AND e.source_environment = 'PRODUCTION'
    AND NOT EXISTS (
      SELECT 1 FROM public.journal_cloud_entitlement_sources s
      WHERE s.owner_user_id = e.user_id AND s.provider = e.source_provider
        AND s.environment = e.source_environment AND s.entitlement_lookup_key = 'journal_cloud'
    )
)
SELECT jsonb_build_object(
  'grants_without_source', count(*),
  'distinct_rehearsals_matched', count(DISTINCT marker),
  'unrecognized_grants', count(*) FILTER (WHERE marker IS NULL),
  'upload_eligible_without_source', count(*) FILTER (WHERE can_upload),
  'all_three_rehearsals_identified_and_closed', count(*) = 3
    AND count(DISTINCT marker) = 3 AND count(*) FILTER (WHERE can_upload) = 0
) AS rehearsal_grant_review
FROM reviewed;
