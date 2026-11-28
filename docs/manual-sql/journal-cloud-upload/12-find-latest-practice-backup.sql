-- Run this whole file manually in the siFia SQL Editor as postgres after the two-version rehearsal.
-- Finds the most recently stored practice backup for the enrolled account.
-- Exercises the lookup using the two existing synthetic objects, and opens a 15-minute QA window.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_authorize_latest_practice_download(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $latest$
DECLARE
  snapshot uuid;
  metadata jsonb;
BEGIN
  SELECT u.snapshot_id INTO snapshot
    FROM journal_cloud_private.snapshot_uploads u
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
    JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
      AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
      AND o.metadata->>'size' = r.ciphertext_bytes::text
    WHERE u.user_id = p_owner
    ORDER BY o.created_at DESC NULLS LAST, u.snapshot_id DESC LIMIT 1;
  IF snapshot IS NULL THEN RAISE EXCEPTION 'Practice download unavailable' USING ERRCODE = '42501'; END IF;
  -- Reuse step 10 for active QA access, device ownership, one-time challenge and stored digest.
  metadata := public.journal_cloud_authorize_practice_download(p_owner,p_fingerprint,p_challenge,snapshot);
  RETURN metadata || jsonb_build_object('snapshotId',snapshot);
END;
$latest$;
REVOKE ALL ON FUNCTION public.journal_cloud_authorize_latest_practice_download(uuid,bytea,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_authorize_latest_practice_download(uuid,bytea,uuid) TO service_role;

DO $window$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  sender constant bytea := decode('2f4bc351fb425ccf83469b295959ce1b004945140e05356c536cba6faa5d99ef','hex');
  receiver constant bytea := decode('5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941','hex');
BEGIN
  PERFORM 1 FROM auth.users WHERE id = qa AND email = 'test@sifia.app' AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the confirmed practice account'; END IF;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,'journal_cloud_private.upload_devices'::regclass))
    OR (SELECT count(*) FROM journal_cloud_private.upload_devices WHERE user_id = qa) <> 2
    OR (SELECT count(*) FROM journal_cloud_private.upload_devices WHERE user_id = qa AND revoked_at IS NULL
        AND key_fingerprint IN (sender,receiver)) <> 2
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa) <> 2 THEN
    RAISE EXCEPTION 'Billing, devices or reservations differ from the two-version practice setup';
  END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '15 minutes'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing marked practice entitlement'; END IF;
END;
$window$;

SAVEPOINT latest_rehearsal;
DO $test$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  receiver constant bytea := decode('5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941','hex');
  expected constant uuid := '93e6d1c6-e671-494d-9752-5977f39a8d4f';
  challenge constant uuid := gen_random_uuid();
  rpc constant regprocedure := 'public.journal_cloud_authorize_latest_practice_download(uuid,bytea,uuid)'::regprocedure;
  found_metadata jsonb;
BEGIN
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected lookup permissions'; END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = challenge,
      prepare_challenge_expires_at = clock_timestamp() + interval '1 minute' WHERE user_id = qa AND key_fingerprint = receiver;
  found_metadata := public.journal_cloud_authorize_latest_practice_download(qa,receiver,challenge);
  IF found_metadata->>'snapshotId' IS DISTINCT FROM expected::text OR found_metadata->>'bytes' IS DISTINCT FROM '1646' THEN
    RAISE EXCEPTION 'The lookup did not return the known second version';
  END IF;
  BEGIN
    PERFORM public.journal_cloud_authorize_latest_practice_download(qa,receiver,challenge);
    RAISE EXCEPTION 'Expected a consumed challenge';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
ROLLBACK TO SAVEPOINT latest_rehearsal;
RELEASE SAVEPOINT latest_rehearsal;
COMMIT;
SELECT true AS latest_practice_backup_ready;
