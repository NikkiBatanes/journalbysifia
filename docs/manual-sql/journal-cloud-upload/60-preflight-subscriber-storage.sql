-- Run manually in the siFia Supabase SQL Editor as postgres.
-- Reads bucket settings and authorization metadata. Does not read stored objects.
WITH target AS (
  SELECT id, public, file_size_limit, allowed_mime_types
  FROM storage.buckets WHERE id = 'journal-cloud-backups'
), storage_policies AS (
  SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'storage' AND tablename IN ('buckets', 'objects')
), storage_roles AS (
  SELECT c.relname AS relation, r.role_name, c.relrowsecurity AS rls_enabled,
    ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES']) p
      WHERE has_table_privilege(r.role_name, c.oid, p) ORDER BY p) AS effective_grants
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) r(role_name)
  WHERE n.nspname = 'storage' AND c.relname IN ('buckets','objects')
)
SELECT jsonb_build_object(
  'subscriber_bucket_exists', EXISTS (SELECT 1 FROM target),
  'subscriber_bucket_settings', (SELECT to_jsonb(t) FROM target t),
  'storage_policies', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.tablename, p.policyname)
    FROM storage_policies p), '[]'::jsonb),
  'storage_role_access', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.relation, r.role_name) FROM storage_roles r)
) AS subscriber_storage_preflight;
