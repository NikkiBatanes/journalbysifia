-- Run manually in the siFia Supabase SQL Editor. Reads catalog metadata only.
-- Check the existing device boundary and available names before preparing hosted
-- recovery-envelope delivery. Works even when the practice window has expired.
WITH target AS (
  SELECT pg_catalog.to_regclass('journal_cloud_private.upload_devices') AS devices,
    pg_catalog.to_regprocedure('public.journal_cloud_enroll_practice_device(uuid,bytea,bytea,uuid)') AS enroll
)
SELECT pg_catalog.jsonb_build_object(
  'device_table_exists', t.devices IS NOT NULL,
  'device_columns', (SELECT pg_catalog.jsonb_agg(a.attname ORDER BY a.attnum)
    FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.devices AND a.attnum > 0 AND NOT a.attisdropped),
  'device_constraints', (SELECT pg_catalog.jsonb_agg(pg_catalog.pg_get_constraintdef(c.oid) ORDER BY c.conname)
    FROM pg_catalog.pg_constraint c WHERE c.conrelid = t.devices AND c.contype IN ('p', 'u', 'f')),
  'enroll_service_execute', pg_catalog.has_function_privilege('service_role', t.enroll, 'EXECUTE'),
  'enroll_authenticated_execute', pg_catalog.has_function_privilege('authenticated', t.enroll, 'EXECUTE'),
  'enroll_anon_execute', pg_catalog.has_function_privilege('anon', t.enroll, 'EXECUTE'),
  'existing_recovery_table', pg_catalog.to_regclass('journal_cloud_private.practice_vault_recovery')::text,
  'existing_recovery_functions', (SELECT COALESCE(pg_catalog.jsonb_agg(p.oid::regprocedure::text ORDER BY p.oid), '[]'::jsonb)
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public','journal_cloud_private')
      AND p.proname IN ('journal_cloud_save_practice_vault_recovery','journal_cloud_read_practice_vault_recovery'))
) AS journal_vault_recovery_preflight
FROM target t;
