-- Run this whole file manually once as postgres. The table starts empty.
-- Only the trusted upload handler may confirm bytes it has already read back.
-- No storage objects, customer entitlements or existing snapshots are changed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE TABLE journal_cloud_private.verified_snapshot_objects (
  user_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  object_id uuid NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, snapshot_id),
  FOREIGN KEY (user_id, snapshot_id) REFERENCES journal_cloud_private.snapshot_uploads ON DELETE CASCADE
);
ALTER TABLE journal_cloud_private.verified_snapshot_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.verified_snapshot_objects FORCE ROW LEVEL SECURITY;
REVOKE ALL ON journal_cloud_private.verified_snapshot_objects FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.journal_cloud_confirm_practice_upload(
  p_owner uuid, p_snapshot uuid, p_verified_bytes bigint, p_verified_sha256 bytea
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $confirm$
DECLARE
  stored_id uuid;
  recorded_id uuid;
BEGIN
  -- The caller derives the owner from Auth and verifies the device proof and
  -- stored ciphertext. Storage metadata alone cannot verify a file's digest.
  SELECT o.id INTO stored_id
    FROM journal_cloud_private.snapshot_uploads u
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
    JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
      AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
    WHERE u.user_id = p_owner AND u.snapshot_id = p_snapshot
      AND r.ciphertext_bytes = p_verified_bytes AND p_verified_bytes BETWEEN 1 AND 2097152
      AND u.encrypted_manifest_sha256 = p_verified_sha256
      AND o.metadata->>'size' = p_verified_bytes::text
    FOR SHARE OF u, r, o;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Verified upload does not match storage and reservation'; END IF;

  INSERT INTO journal_cloud_private.verified_snapshot_objects (user_id,snapshot_id,object_id)
    VALUES (p_owner,p_snapshot,stored_id) ON CONFLICT (user_id,snapshot_id) DO NOTHING;
  SELECT object_id INTO STRICT recorded_id FROM journal_cloud_private.verified_snapshot_objects
    WHERE user_id = p_owner AND snapshot_id = p_snapshot;
  IF recorded_id IS DISTINCT FROM stored_id THEN RAISE EXCEPTION 'Stored object identity changed'; END IF;
  RETURN p_snapshot;
END;
$confirm$;
REVOKE ALL ON FUNCTION public.journal_cloud_confirm_practice_upload(uuid,uuid,bigint,bytea)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_confirm_practice_upload(uuid,uuid,bigint,bytea) TO service_role;

SAVEPOINT probe;
DO $test$
DECLARE
  sample record;
  qa uuid;
  rpc constant regprocedure := 'public.journal_cloud_confirm_practice_upload(uuid,uuid,bigint,bytea)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
     OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected RPC access'; END IF;
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'journal-first-device-qa-26@example.org' AND email_confirmed_at IS NOT NULL;
  SELECT u.snapshot_id, u.encrypted_manifest_sha256 AS digest, r.ciphertext_bytes AS bytes INTO STRICT sample
    FROM journal_cloud_private.snapshot_uploads u JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
    WHERE u.user_id = qa ORDER BY r.created_at, u.snapshot_id LIMIT 1;
  BEGIN
    PERFORM public.journal_cloud_confirm_practice_upload(qa,sample.snapshot_id,sample.bytes + 1,sample.digest);
    RAISE EXCEPTION 'Unexpected confirmation for mismatched bytes';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.journal_cloud_confirm_practice_upload(qa,sample.snapshot_id,sample.bytes,sample.digest);
  PERFORM public.journal_cloud_confirm_practice_upload(qa,sample.snapshot_id,sample.bytes,sample.digest);
  IF (SELECT count(*) FROM journal_cloud_private.verified_snapshot_objects WHERE user_id = qa) <> 1
    THEN RAISE EXCEPTION 'Expected exactly one test confirmation'; END IF;
END;
$test$;
ROLLBACK TO SAVEPOINT probe;
RELEASE SAVEPOINT probe;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_confirm_practice_upload(uuid,uuid,bigint,bytea)') IS NOT NULL AS verified_upload_recording_ready;
