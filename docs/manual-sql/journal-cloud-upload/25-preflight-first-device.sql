-- Run the whole file manually in the siFia Supabase SQL Editor.
-- Catalog metadata only. This does not inspect accounts, journal entries, files,
-- purchase records or recovery codes, and does not open a practice window.
-- Check the intended customer vault namespace and effective access before
-- designing first-device registration for an account with no trusted phone.
WITH target_names(schema_name, object_name) AS (
  VALUES ('journal_cloud_private', 'vaults'),
         ('journal_cloud_private', 'first_device_challenges'),
         ('journal_cloud_private', 'upload_devices'),
         ('public', 'journal_cloud_entitlements')
), relations AS (
  SELECT t.*, c.oid, c.relkind, c.relrowsecurity, c.relforcerowsecurity
  FROM target_names t
  LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = t.schema_name
  LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = t.object_name
), roles(role_name) AS (VALUES ('anon'), ('authenticated'), ('service_role')),
functions AS (
  SELECT n.nspname, p.proname, p.oid, p.prosecdef
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'journal_cloud_private') AND p.prokind = 'f'
    AND p.proname IN ('journal_cloud_has_upload_entitlement',
      'journal_cloud_begin_first_device', 'journal_cloud_confirm_first_device')
)
SELECT pg_catalog.jsonb_build_object(
  'relations', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'schema', r.schema_name, 'name', r.object_name, 'exists', r.oid IS NOT NULL,
    'kind', r.relkind, 'rls', r.relrowsecurity, 'forced_rls', r.relforcerowsecurity,
    'columns', (SELECT COALESCE(pg_catalog.jsonb_agg(a.attname ORDER BY a.attnum), '[]'::jsonb)
      FROM pg_catalog.pg_attribute a WHERE a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped),
    'custom_triggers', (SELECT count(*) FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid = r.oid AND NOT t.tgisinternal AND t.tgenabled <> 'D')
  ) ORDER BY r.schema_name, r.object_name) FROM relations r),
  'roles', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'name', role_name,
    'private_schema_usage', pg_catalog.has_schema_privilege(role_name, 'journal_cloud_private', 'USAGE'),
    'private_schema_create', pg_catalog.has_schema_privilege(role_name, 'journal_cloud_private', 'CREATE'),
    'device_table_any_write', pg_catalog.has_table_privilege(role_name,
      (SELECT oid FROM relations WHERE object_name = 'upload_devices'), 'INSERT,UPDATE,DELETE,TRUNCATE')
  ) ORDER BY role_name) FROM roles),
  'functions', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'schema', f.nspname, 'name', f.proname, 'args', pg_catalog.pg_get_function_identity_arguments(f.oid),
    'security_definer', f.prosecdef, 'definition_md5', pg_catalog.md5(pg_catalog.pg_get_functiondef(f.oid)),
    'authenticated_execute', pg_catalog.has_function_privilege('authenticated', f.oid, 'EXECUTE'),
    'anon_execute', pg_catalog.has_function_privilege('anon', f.oid, 'EXECUTE'),
    'service_role_execute', pg_catalog.has_function_privilege('service_role', f.oid, 'EXECUTE')
  ) ORDER BY f.nspname, f.proname, f.oid), '[]'::jsonb) FROM functions f)
) AS first_device_preflight;
