-- Run this whole file manually as postgres after reviewing Step 60.
-- Creates the destination for encrypted subscriber backups. The initial per-file
-- cap matches the 2 MiB encrypted upload rehearsal. Total quota is separate.
-- An exact rerun verifies the configuration. Conflicting settings abort the transaction.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $setup$
DECLARE
  bucket CONSTANT text := 'journal-cloud-backups';
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_class
      WHERE oid IN ('storage.buckets'::regclass, 'storage.objects'::regclass)
        AND relrowsecurity) <> 2 THEN
    RAISE EXCEPTION 'Expected row security on both storage tables';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c
    WHERE r.rolname IN ('anon', 'authenticated')
      AND c.oid IN ('storage.buckets'::regclass, 'storage.objects'::regclass)
      AND (r.rolsuper OR r.rolbypassrls OR pg_catalog.pg_has_role(r.oid, c.relowner, 'MEMBER')
           OR pg_catalog.has_table_privilege(r.oid, c.oid, 'TRUNCATE'))
  ) THEN
    RAISE EXCEPTION 'Unexpected storage privileges for a client role';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = bucket OR name = bucket) THEN
    CREATE POLICY journal_subscriber_backup_bucket ON storage.buckets
      AS RESTRICTIVE FOR ALL TO anon, authenticated
      USING (id IS DISTINCT FROM 'journal-cloud-backups')
      WITH CHECK (id IS DISTINCT FROM 'journal-cloud-backups');
    CREATE POLICY journal_subscriber_backup_objects ON storage.objects
      AS RESTRICTIVE FOR ALL TO anon, authenticated
      USING (bucket_id IS DISTINCT FROM 'journal-cloud-backups')
      WITH CHECK (bucket_id IS DISTINCT FROM 'journal-cloud-backups');

    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (bucket, bucket, false, 2097152, ARRAY['application/octet-stream']);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = bucket AND name = bucket
      AND public IS FALSE AND file_size_limit = 2097152
      AND allowed_mime_types = ARRAY['application/octet-stream']::text[]) THEN
    RAISE EXCEPTION 'Subscriber backup bucket settings differ from the expected configuration';
  END IF;

  IF (SELECT count(*) FROM pg_catalog.pg_policies p
      JOIN (VALUES
        ('buckets', 'journal_subscriber_backup_bucket', 'id'),
        ('objects', 'journal_subscriber_backup_objects', 'bucket_id')
      ) expected(tbl, policy, col)
        ON p.tablename = expected.tbl AND p.policyname = expected.policy
      WHERE p.schemaname = 'storage' AND p.permissive = 'RESTRICTIVE' AND p.cmd = 'ALL'
        AND p.roles @> ARRAY['anon','authenticated']::name[] AND cardinality(p.roles) = 2
        AND p.qual = format('(%I IS DISTINCT FROM %L::text)', expected.col, bucket)
        AND p.with_check = p.qual) <> 2 THEN
    RAISE EXCEPTION 'Expected restrictive subscriber backup policies on both storage tables';
  END IF;
END;
$setup$;

SET LOCAL ROLE anon;
DO $anon_check$
BEGIN
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'journal-cloud-backups') THEN
    RAISE EXCEPTION 'Anonymous client can see the subscriber backup bucket';
  END IF;
END;
$anon_check$;
RESET ROLE;

SET LOCAL ROLE authenticated;
DO $authenticated_check$
BEGIN
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'journal-cloud-backups') THEN
    RAISE EXCEPTION 'Authenticated client can see the subscriber backup bucket directly';
  END IF;
END;
$authenticated_check$;
RESET ROLE;

COMMIT;
SELECT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'journal-cloud-backups'
  AND name = id AND public IS FALSE AND file_size_limit = 2097152
  AND allowed_mime_types = ARRAY['application/octet-stream']::text[]) AS subscriber_backup_bucket_ready;
