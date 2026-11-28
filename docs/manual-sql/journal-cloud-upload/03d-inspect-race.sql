-- Run manually after both race tabs finish. One read-only statement, no placeholders.
WITH qa AS (
  SELECT id FROM auth.users WHERE email = 'journal-recovery-qa-b343a0fd@example.org'
)
SELECT jsonb_build_object(
  'qa_account_count', (SELECT count(*) FROM qa),
  'entitlement', COALESCE((
    SELECT CASE WHEN e.last_verified_at = timestamptz '2000-01-01 00:03:00+00'
                THEN 'race_fixture' ELSE 'other' END
    FROM public.journal_cloud_entitlements e JOIN qa ON qa.id = e.user_id
  ), 'absent'),
  'billing_source_exists', EXISTS (
    SELECT 1 FROM public.journal_cloud_entitlement_sources s JOIN qa ON qa.id = s.owner_user_id
  ),
  'quota_account_exists', EXISTS (
    SELECT 1 FROM journal_cloud_private.quota_accounts q JOIN qa ON qa.id = q.user_id
  ),
  'race_reservations', count(*) FILTER (WHERE r.snapshot_id IN
    ('a328f387-a541-421c-a955-85f5473eb95a', '63d370dc-47dc-4d07-ac30-ab254a22c897')),
  'other_reservations', count(*) FILTER (WHERE r.snapshot_id NOT IN
    ('a328f387-a541-421c-a955-85f5473eb95a', '63d370dc-47dc-4d07-ac30-ab254a22c897')),
  'enabled_custom_entitlement_triggers', ARRAY(
    SELECT tgname FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.journal_cloud_entitlements'::regclass
      AND NOT tgisinternal AND tgenabled <> 'D' ORDER BY tgname
  )
) AS quota_race_diagnostic
FROM journal_cloud_private.snapshot_reservations r JOIN qa ON qa.id = r.user_id;
