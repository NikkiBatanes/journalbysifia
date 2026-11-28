-- Run the entire file once as postgres after Step 34. Only the two dedicated
-- first-phone practice logins can use this route. Existing practice files are
-- read as metadata. All simulated billing and device changes roll back.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

ALTER TABLE journal_cloud_private.upload_devices
  ADD COLUMN restore_challenge uuid,
  ADD COLUMN restore_challenge_expires_at timestamptz,
  ADD CHECK ((restore_challenge IS NULL) = (restore_challenge_expires_at IS NULL));

CREATE FUNCTION journal_cloud_private.practice_restore_deadline(p_owner uuid, p_fingerprint bytea)
RETURNS timestamptz LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $lock$
DECLARE deadline timestamptz;
BEGIN
  PERFORM 1 FROM public.journal_cloud_entitlements e
    JOIN auth.users a ON a.id = e.user_id
    JOIN journal_cloud_private.vaults v ON v.user_id = e.user_id
    WHERE e.user_id = p_owner AND e.state = 'inactive' AND v.first_device = p_fingerprint
      AND a.email_confirmed_at IS NOT NULL AND a.email IN
      ('journal-first-device-qa-26@example.org', 'journal-first-android-qa-31@example.org')
    FOR SHARE OF e;
  IF FOUND THEN
    deadline := journal_cloud_private.ordinary_expiry_recovery_deadline(p_owner);
  END IF;
  IF deadline IS NULL OR deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'Restore unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN deadline;
END;
$lock$;

CREATE FUNCTION journal_cloud_private.issue_expired_restore_challenge(p_owner uuid, p_fingerprint bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $issue$
DECLARE
  deadline timestamptz := journal_cloud_private.practice_restore_deadline(p_owner, p_fingerprint);
  challenge uuid;
  challenge_end timestamptz;
BEGIN
  SELECT restore_challenge, restore_challenge_expires_at INTO challenge, challenge_end
    FROM journal_cloud_private.upload_devices WHERE user_id = p_owner AND key_fingerprint = p_fingerprint
      AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND OR deadline <= clock_timestamp() THEN
    RAISE EXCEPTION 'Restore unavailable' USING ERRCODE = '42501';
  END IF;
  IF challenge_end > clock_timestamp() THEN RETURN challenge; END IF;
  challenge := gen_random_uuid();
  UPDATE journal_cloud_private.upload_devices SET restore_challenge = challenge,
    restore_challenge_expires_at = least(deadline, clock_timestamp() + interval '2 minutes')
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint;
  RETURN challenge;
END;
$issue$;

CREATE FUNCTION public.journal_cloud_request_expired_restore_challenge(p_fingerprint bytea)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$ SELECT journal_cloud_private.issue_expired_restore_challenge(auth.uid(), p_fingerprint) $fn$;

-- Edge verifies the device signature for this specific selection and the session.
-- NULL snapshot requests the ten most recent verified practice backups.
CREATE FUNCTION public.journal_cloud_authorize_expired_restore(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid, p_snapshot uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $read$
DECLARE
  deadline timestamptz := journal_cloud_private.practice_restore_deadline(p_owner, p_fingerprint);
  result jsonb;
  challenge_end timestamptz;
BEGIN
  SELECT restore_challenge_expires_at INTO challenge_end FROM journal_cloud_private.upload_devices
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint AND revoked_at IS NULL
      AND restore_challenge = p_challenge FOR UPDATE;
  IF NOT FOUND OR least(deadline, challenge_end) <= clock_timestamp() THEN
    RAISE EXCEPTION 'Restore unavailable' USING ERRCODE = '42501';
  END IF;
  WITH verified AS (
    SELECT v.snapshot_id, r.created_at, r.ciphertext_bytes, u.encrypted_manifest_sha256
    FROM journal_cloud_private.verified_snapshot_objects v
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
    JOIN journal_cloud_private.snapshot_uploads u USING (user_id, snapshot_id)
    JOIN storage.objects o ON o.id = v.object_id AND o.bucket_id = 'journal-cloud-signed-practice'
      AND o.name = v.user_id::text || '/' || v.snapshot_id::text || '.bin'
      AND o.metadata->>'size' = r.ciphertext_bytes::text
    WHERE v.user_id = p_owner AND (p_snapshot IS NULL OR v.snapshot_id = p_snapshot)
      AND r.ciphertext_bytes BETWEEN 1 AND 2097152
    ORDER BY r.created_at DESC, v.snapshot_id DESC LIMIT 10
  )
  SELECT CASE WHEN p_snapshot IS NULL THEN coalesce(jsonb_agg(jsonb_build_object(
    'snapshotId', snapshot_id, 'createdAt', created_at, 'bytes', ciphertext_bytes)
    ORDER BY created_at DESC, snapshot_id DESC), '[]'::jsonb)
    ELSE (SELECT jsonb_build_object('bytes', ciphertext_bytes,
      'sha256', encode(encrypted_manifest_sha256, 'hex')) FROM verified) END
    INTO result FROM verified;
  IF result IS NULL OR least(deadline, challenge_end) <= clock_timestamp() THEN
    RAISE EXCEPTION 'Restore unavailable' USING ERRCODE = '42501';
  END IF;
  UPDATE journal_cloud_private.upload_devices SET restore_challenge = NULL, restore_challenge_expires_at = NULL
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint;
  RETURN result;
END;
$read$;

REVOKE ALL ON FUNCTION journal_cloud_private.practice_restore_deadline(uuid,bytea),
  journal_cloud_private.issue_expired_restore_challenge(uuid,bytea),
  public.journal_cloud_request_expired_restore_challenge(bytea),
  public.journal_cloud_authorize_expired_restore(uuid,bytea,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_request_expired_restore_challenge(bytea) TO authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_authorize_expired_restore(uuid,bytea,uuid,uuid) TO service_role;

SAVEPOINT practice;
DO $test$
DECLARE
  qa uuid;
  phone bytea;
  snapshot uuid;
  nonce uuid;
  history jsonb;
  info jsonb;
  end_time timestamptz := statement_timestamp() - interval '1 day';
  event_prefix text := gen_random_uuid()::text;
BEGIN
  SELECT a.id, v.first_device INTO STRICT qa, phone FROM auth.users a
    JOIN journal_cloud_private.vaults v ON v.user_id = a.id
    JOIN public.journal_cloud_entitlements e ON e.user_id = a.id
    WHERE a.email = 'journal-first-android-qa-31@example.org' AND a.email_confirmed_at IS NOT NULL
      AND e.last_verified_at = timestamptz '2000-01-01 00:31:00+00'
      AND e.source_environment = 'PRODUCTION' AND e.source_provider = 'revenuecat' AND e.state = 'active'
    FOR UPDATE OF e;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('public.journal_cloud_webhook_inbox'::regclass, 'public.journal_cloud_billing_events'::regclass,
      'public.journal_cloud_entitlements'::regclass, 'public.journal_cloud_entitlement_sources'::regclass,
      'journal_cloud_private.upload_devices'::regclass)
      AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass AND tgname = 'remember_verified_access_end'
        AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure)) THEN
    RAISE EXCEPTION 'Unexpected practice billing source or trigger';
  END IF;

  PERFORM public.reconcile_journal_cloud_entitlement(event_prefix || '-1', repeat('a',64), 'RENEWAL',
    'reconcile','journal_cloud_event','PRODUCTION',qa,qa::text,'journal_cloud:monthly',
    end_time - interval '1 month',true,end_time,end_time - interval '1 month');
  PERFORM public.reconcile_journal_cloud_entitlement(event_prefix || '-2', repeat('b',64), 'EXPIRATION',
    'reconcile','verified_ordinary_expiry','PRODUCTION',qa,qa::text,'journal_cloud:monthly',
    end_time,false,end_time,end_time);
  nonce := journal_cloud_private.issue_expired_restore_challenge(qa,phone);
  history := public.journal_cloud_authorize_expired_restore(qa,phone,nonce,NULL);
  IF coalesce(jsonb_array_length(history),0) = 0 THEN RAISE EXCEPTION 'Missing verified practice history'; END IF;
  snapshot := (history->0->>'snapshotId')::uuid;
  BEGIN
    PERFORM public.journal_cloud_authorize_expired_restore(qa,phone,nonce,snapshot);
    RAISE EXCEPTION 'Consumed challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  nonce := journal_cloud_private.issue_expired_restore_challenge(qa,phone);
  BEGIN
    PERFORM public.journal_cloud_authorize_expired_restore(qa,phone,nonce,gen_random_uuid());
    RAISE EXCEPTION 'Unknown snapshot accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE journal_cloud_private.upload_devices SET revoked_at = now() WHERE user_id = qa AND key_fingerprint = phone;
    PERFORM public.journal_cloud_authorize_expired_restore(qa,phone,nonce,snapshot);
    RAISE EXCEPTION 'Revoked device accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM journal_cloud_private.reserve_snapshot_for_owner(qa,gen_random_uuid(),1);
    RAISE EXCEPTION 'Expired subscription allowed upload reservation';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  info := public.journal_cloud_authorize_expired_restore(qa,phone,nonce,snapshot);
  IF info->>'bytes' IS DISTINCT FROM history->0->>'bytes' OR coalesce(info->>'sha256','') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Verified file metadata differs';
  END IF;
  IF has_function_privilege('authenticated','public.journal_cloud_authorize_expired_restore(uuid,bytea,uuid,uuid)','EXECUTE')
    OR has_function_privilege('anon','public.journal_cloud_request_expired_restore_challenge(bytea)','EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected public access';
  END IF;
END;
$test$;
ROLLBACK TO SAVEPOINT practice;
RELEASE SAVEPOINT practice;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_authorize_expired_restore(uuid,bytea,uuid,uuid)') IS NOT NULL
  AS expired_first_phone_restore_ready;
