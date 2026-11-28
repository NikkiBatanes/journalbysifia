-- Run manually in the siFia SQL Editor after the practice photo backup is stored.
-- Adds a service-only list of recent practice backups. Opens the existing QA account for 15 minutes.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_list_practice_backups(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $list$
DECLARE
  versions jsonb;
BEGIN
  -- Authorize the enrolled device and consume its signed challenge before exposing even dates or sizes.
  PERFORM public.journal_cloud_authorize_latest_practice_download(p_owner,p_fingerprint,p_challenge);
  SELECT jsonb_agg(jsonb_build_object('snapshotId',v.snapshot_id,'createdAt',v.created_at,'bytes',v.ciphertext_bytes)
           ORDER BY v.created_at DESC, v.snapshot_id DESC) INTO versions
    FROM (
      SELECT u.snapshot_id, o.created_at, r.ciphertext_bytes
        FROM journal_cloud_private.snapshot_uploads u
        JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
        JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
          AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
          AND o.metadata->>'size' = r.ciphertext_bytes::text
        WHERE u.user_id = p_owner AND o.created_at IS NOT NULL AND r.ciphertext_bytes BETWEEN 1 AND 16384
        ORDER BY o.created_at DESC, u.snapshot_id DESC LIMIT 10
    ) v;
  RETURN coalesce(versions,'[]'::jsonb);
END;
$list$;
REVOKE ALL ON FUNCTION public.journal_cloud_list_practice_backups(uuid,bytea,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_list_practice_backups(uuid,bytea,uuid) TO service_role;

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
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa) <> 3 THEN
    RAISE EXCEPTION 'Billing, devices or reservations differ from the three-version practice setup';
  END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '15 minutes'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing marked practice entitlement'; END IF;
END;
$window$;

SAVEPOINT verify_history;
DO $verify$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  receiver constant bytea := decode('5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941','hex');
  challenge constant uuid := gen_random_uuid();
  rpc constant regprocedure := 'public.journal_cloud_list_practice_backups(uuid,bytea,uuid)'::regprocedure;
  versions jsonb;
BEGIN
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected version-list permissions'; END IF;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = challenge,
    prepare_challenge_expires_at = clock_timestamp() + interval '1 minute' WHERE user_id = qa AND key_fingerprint = receiver;
  versions := public.journal_cloud_list_practice_backups(qa,receiver,challenge);
  IF jsonb_array_length(versions) IS DISTINCT FROM 3 OR versions->0->>'bytes' IS DISTINCT FROM '2141'
    OR versions->1->>'snapshotId' IS DISTINCT FROM '93e6d1c6-e671-494d-9752-5977f39a8d4f'
    OR versions->2->>'bytes' IS DISTINCT FROM '1646' THEN RAISE EXCEPTION 'Expected the three stored practice versions, newest first'; END IF;
  BEGIN
    PERFORM public.journal_cloud_list_practice_backups(qa,receiver,challenge);
    RAISE EXCEPTION 'Challenge unexpectedly reusable';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$verify$;
ROLLBACK TO SAVEPOINT verify_history;
RELEASE SAVEPOINT verify_history;
COMMIT;
SELECT true AS practice_backup_history_ready;
