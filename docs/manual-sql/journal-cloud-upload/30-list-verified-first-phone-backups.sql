-- Run the whole file once in the siFia SQL Editor as postgres after Step 29
-- and the two hosted upload confirmations. Only the marked QA login is renewed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_list_first_phone_backups(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $list$
DECLARE
  deadline timestamptz;
  versions jsonb;
BEGIN
  -- The server verifies the history signature and supplies the authenticated owner.
  SELECT e.expires_at INTO deadline
    FROM public.journal_cloud_entitlements e JOIN auth.users a ON a.id = e.user_id
    WHERE e.user_id = p_owner AND a.email = 'journal-first-device-qa-26@example.org'
      AND a.email_confirmed_at IS NOT NULL AND e.state = 'active' AND e.source_environment = 'PRODUCTION'
      AND e.source_provider = 'revenuecat' AND e.last_verified_at = timestamptz '2000-01-01 00:27:00+00'
      AND e.expires_at > clock_timestamp()
    FOR SHARE OF e;
  IF NOT FOUND THEN RAISE EXCEPTION 'History unavailable' USING ERRCODE = '42501'; END IF;

  UPDATE journal_cloud_private.upload_devices d
    SET prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    FROM journal_cloud_private.vaults v
    WHERE v.user_id = p_owner AND v.first_device = p_fingerprint
      AND d.user_id = v.user_id AND d.key_fingerprint = v.first_device AND d.revoked_at IS NULL
      AND d.prepare_challenge = p_challenge AND d.prepare_challenge_expires_at > clock_timestamp();
  IF NOT FOUND OR deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'History unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('snapshotId', h.snapshot_id, 'createdAt', h.created_at,
      'bytes', h.ciphertext_bytes) ORDER BY h.created_at DESC, h.snapshot_id DESC), '[]'::jsonb)
    INTO versions FROM (
      SELECT r.snapshot_id, r.created_at, r.ciphertext_bytes
        FROM journal_cloud_private.verified_snapshot_objects v
        JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
        JOIN storage.objects o ON o.id = v.object_id AND o.bucket_id = 'journal-cloud-signed-practice'
          AND o.name = v.user_id::text || '/' || v.snapshot_id::text || '.bin'
          AND o.metadata->>'size' = r.ciphertext_bytes::text
        WHERE v.user_id = p_owner AND r.ciphertext_bytes BETWEEN 1 AND 2097152
        ORDER BY r.created_at DESC, r.snapshot_id DESC LIMIT 10
    ) h;
  RETURN versions;
END;
$list$;

REVOKE ALL ON FUNCTION public.journal_cloud_list_first_phone_backups(uuid,bytea,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_list_first_phone_backups(uuid,bytea,uuid) TO service_role;

DO $window$
DECLARE
  qa uuid;
BEGIN
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'journal-first-device-qa-26@example.org'
    AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('public.journal_cloud_entitlements'::regclass, 'journal_cloud_private.upload_devices'::regclass,
                      'journal_cloud_private.verified_snapshot_objects'::regclass)) THEN
    RAISE EXCEPTION 'Unexpected billing source or custom trigger for this rehearsal';
  END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '1 hour'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:27:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing marked QA entitlement'; END IF;
END;
$window$;

SAVEPOINT history_probe;
DO $verify$
DECLARE
  qa uuid;
  phone bytea;
  challenge uuid := gen_random_uuid();
  versions jsonb;
  rpc constant regprocedure := 'public.journal_cloud_list_first_phone_backups(uuid,bytea,uuid)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected history permissions'; END IF;
  SELECT v.user_id, v.first_device INTO STRICT qa, phone FROM journal_cloud_private.vaults v
    JOIN auth.users a ON a.id = v.user_id WHERE a.email = 'journal-first-device-qa-26@example.org';
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = challenge,
    prepare_challenge_expires_at = clock_timestamp() + interval '1 minute' WHERE user_id = qa AND key_fingerprint = phone;
  versions := public.journal_cloud_list_first_phone_backups(qa,phone,challenge);
  IF jsonb_array_length(versions) < 2 THEN RAISE EXCEPTION 'Expected both confirmed first-phone samples'; END IF;
  BEGIN
    PERFORM public.journal_cloud_list_first_phone_backups(qa,phone,challenge);
    RAISE EXCEPTION 'Used challenge was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Simulate a missing backing file by changing only disposable QA metadata.
  -- The savepoint restores the real references and device challenge before commit.
  UPDATE journal_cloud_private.verified_snapshot_objects SET object_id = gen_random_uuid() WHERE user_id = qa;
  challenge := gen_random_uuid();
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge = challenge,
    prepare_challenge_expires_at = clock_timestamp() + interval '1 minute' WHERE user_id = qa AND key_fingerprint = phone;
  IF public.journal_cloud_list_first_phone_backups(qa,phone,challenge) IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'History listed a file without a matching verified object';
  END IF;
END;
$verify$;
ROLLBACK TO SAVEPOINT history_probe;
RELEASE SAVEPOINT history_probe;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_list_first_phone_backups(uuid,bytea,uuid)') IS NOT NULL AS verified_backup_history_ready;
