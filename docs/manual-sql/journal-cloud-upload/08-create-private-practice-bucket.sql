-- Run the entire file manually in the siFia Supabase SQL Editor as postgres.
-- Creates the empty destination for the signed upload rehearsal. No test account
-- or substitutions needed. Run again to verify the same configuration.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $setup$
DECLARE
  bucket CONSTANT text := 'journal-cloud-signed-practice';
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_class
      WHERE oid IN ('storage.buckets'::regclass, 'storage.objects'::regclass)
        AND relrowsecurity) <> 2 THEN
    RAISE EXCEPTION 'Expected row security on both storage tables';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = bucket OR name = bucket) THEN
    -- These two rules deny direct client access to this bucket, even if another
    -- policy permits access. For every other bucket their predicates are true.
    CREATE POLICY journal_signed_practice_objects ON storage.objects
      AS RESTRICTIVE FOR ALL TO anon, authenticated
      USING (bucket_id IS DISTINCT FROM 'journal-cloud-signed-practice')
      WITH CHECK (bucket_id IS DISTINCT FROM 'journal-cloud-signed-practice');

    CREATE POLICY journal_signed_practice_bucket ON storage.buckets
      AS RESTRICTIVE FOR ALL TO anon, authenticated
      USING (id IS DISTINCT FROM 'journal-cloud-signed-practice')
      WITH CHECK (id IS DISTINCT FROM 'journal-cloud-signed-practice');

    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (bucket, bucket, false, 16384, ARRAY['application/octet-stream']);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = bucket AND name = bucket
      AND public IS FALSE AND file_size_limit = 16384
      AND allowed_mime_types = ARRAY['application/octet-stream']::text[]) THEN
    RAISE EXCEPTION 'Bucket settings differ from the signed upload rehearsal';
  END IF;

  IF (SELECT count(*) FROM pg_catalog.pg_policies p
      JOIN (VALUES
        ('objects', 'journal_signed_practice_objects', 'bucket_id'),
        ('buckets', 'journal_signed_practice_bucket', 'id')
      ) expected(tbl, policy, col)
        ON p.tablename = expected.tbl AND p.policyname = expected.policy
      WHERE p.schemaname = 'storage' AND p.permissive = 'RESTRICTIVE' AND p.cmd = 'ALL'
        AND p.roles @> ARRAY['anon','authenticated']::name[] AND cardinality(p.roles) = 2
        AND p.qual = format('(%I IS DISTINCT FROM %L::text)', expected.col, bucket)
        AND p.with_check = p.qual) <> 2 THEN
    RAISE EXCEPTION 'Bucket access policies differ from the signed upload rehearsal';
  END IF;
END;
$setup$;

SELECT 'journal-cloud-signed-practice' AS verified_bucket, true AS private_bucket_ready,
       16384 AS max_practice_file_bytes;
COMMIT;
