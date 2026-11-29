-- Run manually in the siFia Supabase SQL Editor. This reads catalog metadata only.
-- It reports installed scheduling components and the current billing write boundary.
-- Job commands, secrets, customer rows and journal data are never selected.
WITH target AS (
  SELECT pg_catalog.to_regprocedure(
    'public.reconcile_journal_cloud_entitlement(text,text,text,text,text,text,uuid,text,text,timestamptz,boolean,timestamptz,timestamptz)'
  ) AS reconcile
)
SELECT pg_catalog.jsonb_build_object(
  'cron_installed', EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron'),
  'pg_net_installed', EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_net'),
  'vault_installed', EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'supabase_vault'),
  'reconciliation_exists', reconcile IS NOT NULL,
  'service_role_can_reconcile', pg_catalog.has_function_privilege('service_role', reconcile, 'EXECUTE'),
  'authenticated_can_reconcile', pg_catalog.has_function_privilege('authenticated', reconcile, 'EXECUTE'),
  'anon_can_reconcile', pg_catalog.has_function_privilege('anon', reconcile, 'EXECUTE'),
  'ordinary_expiry_check_exists', pg_catalog.to_regprocedure(
    'journal_cloud_private.ordinary_expiry_recovery_deadline(uuid)'
  ) IS NOT NULL
) AS billing_recovery_preflight FROM target;
