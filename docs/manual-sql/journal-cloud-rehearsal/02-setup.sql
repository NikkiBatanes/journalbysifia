-- Run manually in the existing siFia project's Supabase SQL Editor.
-- In the editor copy only, replace the UID placeholder with the dedicated
-- practice account's UID from Authentication > Users. Run the entire file.
-- This creates one private bucket and two object policies in one transaction.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $setup$
DECLARE
  practice_user uuid := 'REPLACE_WITH_TEST_USER_UID';
  bucket constant text := 'journal-cloud-rehearsal';
  avatar_read constant text := $expr$(bucket_id = 'avatars'::text)$expr$;
  avatar_write constant text := $expr$((bucket_id = 'avatars'::text) AND (auth.role() = 'authenticated'::text) AND (split_part(name, '/'::text, 1) = (auth.uid())::text))$expr$;
  allowed_entry text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = practice_user) THEN
    RAISE EXCEPTION 'The designated test UID was not found in this project';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = bucket OR name = bucket) THEN
    RAISE EXCEPTION 'The rehearsal bucket already exists. Stop and verify its setup';
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES (bucket, bucket, false, 16384, ARRAY['application/octet-stream']::text[]);

  allowed_entry := format(
    '(bucket_id = %L AND (SELECT auth.uid()) = %L::uuid AND name = %L)',
    bucket, practice_user, practice_user::text || '/entry-v1.bin'
  );
  EXECUTE format('CREATE POLICY journal_rehearsal_read ON storage.objects FOR SELECT TO authenticated USING (%s)', allowed_entry);
  EXECUTE format('CREATE POLICY journal_rehearsal_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK (%s)', allowed_entry);

  -- Compare the pre-existing rules to the reviewed metadata while the new
  -- object policies are still uncommitted. Any mismatch rolls back the setup.
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'storage' AND c.relname IN ('objects', 'buckets') AND c.relrowsecurity) <> 2
    OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'buckets')
    OR EXISTS (
      WITH expected(policyname, cmd, qual, with_check) AS (VALUES
        ('Avatars are publicly accessible', 'SELECT', avatar_read, NULL::text),
        ('Users can delete their own avatar', 'DELETE', avatar_write, NULL::text),
        ('Users can update their own avatar', 'UPDATE', avatar_write, NULL::text),
        ('Users can upload their own avatar', 'INSERT', NULL::text, avatar_write)
      ), actual AS (
        SELECT policyname::text, cmd, qual, with_check, roles, permissive
        FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
          AND policyname NOT IN ('journal_rehearsal_read', 'journal_rehearsal_insert')
      )
      SELECT 1 FROM expected e FULL JOIN actual a USING (policyname)
      WHERE a.cmd IS DISTINCT FROM e.cmd OR a.qual IS DISTINCT FROM e.qual
         OR a.with_check IS DISTINCT FROM e.with_check OR a.roles IS DISTINCT FROM ARRAY['public']::name[]
         OR a.permissive IS DISTINCT FROM 'PERMISSIVE'
    ) THEN
    RAISE EXCEPTION 'Storage security settings differ from the reviewed preflight. Setup cancelled';
  END IF;
END;
$setup$;

COMMIT;

SELECT jsonb_build_object(
  'private_bucket', b.public IS FALSE,
  'file_size_limit_bytes', b.file_size_limit,
  'allowed_mime_types', b.allowed_mime_types,
  'rehearsal_policies', (
    SELECT jsonb_agg(p.cmd ORDER BY p.cmd)
    FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects'
      AND p.policyname IN ('journal_rehearsal_read', 'journal_rehearsal_insert')
      AND p.roles = ARRAY['authenticated']::name[]
  )
) AS journal_cloud_rehearsal_setup
FROM storage.buckets b WHERE b.id = 'journal-cloud-rehearsal';
