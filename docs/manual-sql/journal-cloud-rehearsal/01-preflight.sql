-- Run manually in the siFia Supabase SQL Editor. Read-only.
-- Checks storage configuration without reading journal files or user identities.
WITH relations AS (
  SELECT c.oid, c.relname, c.relrowsecurity FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'storage' AND c.relname IN ('objects', 'buckets')
)
SELECT jsonb_build_object(
  'rehearsal_bucket_exists', EXISTS (
    SELECT 1 FROM storage.buckets WHERE id = 'journal-cloud-rehearsal'
  ),
  'tables', (SELECT jsonb_object_agg(relname, relrowsecurity) FROM relations),
  'storage_policies', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'table', tablename, 'name', policyname, 'command', cmd, 'roles', roles,
      'mode', permissive, 'using', qual, 'with_check', with_check
    ) ORDER BY tablename, policyname)
    FROM pg_policies WHERE schemaname = 'storage' AND tablename IN ('objects', 'buckets')
  ), '[]'::jsonb)
) AS journal_cloud_rehearsal_preflight;
