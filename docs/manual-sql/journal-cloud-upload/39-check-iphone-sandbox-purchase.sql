-- Run manually in the siFia Supabase SQL Editor. Read-only, iPhone QA account only.
-- Step 27 created the original production fixture with a fixed verification marker.
WITH qa AS (
  SELECT id FROM auth.users
  WHERE email = 'journal-first-device-qa-26@example.org' AND email_confirmed_at IS NOT NULL
), events AS (
  SELECT e.event_type, e.product_id, e.disposition, e.authoritative_active, e.received_at
  FROM public.journal_cloud_billing_events e JOIN qa ON qa.id = e.owner_user_id
  WHERE e.provider = 'revenuecat' AND e.environment = 'SANDBOX'
)
SELECT jsonb_build_object(
  'qa_account_found', EXISTS (SELECT 1 FROM qa),
  'sandbox_events', COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'type', event_type, 'product', product_id, 'disposition', disposition,
    'active_at_processing', authoritative_active, 'received_at', received_at
  ) ORDER BY received_at) FROM events), '[]'::jsonb),
  'sandbox_source_active', (SELECT s.authoritative_active
    FROM public.journal_cloud_entitlement_sources s JOIN qa ON qa.id = s.owner_user_id
    WHERE s.provider = 'revenuecat' AND s.environment = 'SANDBOX'
      AND s.entitlement_lookup_key = 'journal_cloud'),
  'production_fixture_still_closed', EXISTS (
    SELECT 1 FROM public.journal_cloud_entitlements e JOIN qa ON qa.id = e.user_id
    WHERE e.source_environment = 'PRODUCTION' AND e.source_provider = 'revenuecat'
      AND e.last_verified_at = timestamptz '2000-01-01 00:27:00+00' AND e.expires_at <= now()
  )
) AS iphone_sandbox_purchase_check;
