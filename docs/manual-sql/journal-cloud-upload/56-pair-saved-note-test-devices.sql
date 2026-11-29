-- Run this file once manually as postgres. Scoped to the Step 55 test vault.
-- The Edge handlers verify an operation-specific signature before calling this
-- function. Pairing additionally verifies the candidate device's signature.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE FUNCTION public.journal_cloud_saved_note_device_operation(
  p_owner uuid, p_device bytea, p_challenge uuid, p_operation text,
  p_candidate bytea DEFAULT NULL, p_snapshot uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $operation$
DECLARE
  vault journal_cloud_private.vaults%ROWTYPE;
  deadline timestamptz;
  result jsonb;
BEGIN
  IF p_owner IS DISTINCT FROM 'cec56f15-6a72-428a-bf78-a7ac123b701b'::uuid
     OR p_operation IS NULL OR p_operation NOT IN ('enroll','wrapper','versions','download')
     OR (p_operation = 'enroll') <> (p_candidate IS NOT NULL)
     OR (p_operation = 'download') <> (p_snapshot IS NOT NULL)
     OR (p_candidate IS NOT NULL AND (octet_length(p_candidate) <> 32 OR p_candidate = p_device))
     THEN RAISE insufficient_privilege; END IF;

  SELECT e.expires_at INTO deadline FROM public.journal_cloud_entitlements e JOIN auth.users a ON a.id=e.user_id
    WHERE e.user_id=p_owner AND a.email='journal-note-pair-qa-55@example.org' AND a.email_confirmed_at IS NOT NULL
      AND a.raw_app_meta_data->>'journal_rehearsal'='saved-note-pair-55'
      AND e.last_verified_at=timestamptz '2000-01-01 00:55:00+00'
      AND e.state='active' AND e.source_provider='revenuecat' AND e.source_environment='PRODUCTION'
      AND NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources s WHERE s.owner_user_id=p_owner)
    FOR UPDATE OF e;
  IF NOT FOUND OR deadline IS NULL OR deadline <= clock_timestamp() THEN RAISE insufficient_privilege; END IF;
  SELECT v.* INTO STRICT vault FROM journal_cloud_private.vaults v WHERE v.user_id=p_owner;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge=NULL, prepare_challenge_expires_at=NULL
    WHERE user_id=p_owner AND key_fingerprint=p_device AND revoked_at IS NULL AND prepare_challenge=p_challenge
      AND prepare_challenge_expires_at > clock_timestamp() AND deadline > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  IF p_operation='enroll' THEN
    IF vault.first_device IS DISTINCT FROM p_device THEN RAISE insufficient_privilege; END IF;
    INSERT INTO journal_cloud_private.upload_devices(user_id,key_fingerprint) VALUES(p_owner,p_candidate)
      ON CONFLICT (user_id,key_fingerprint) DO NOTHING;
    PERFORM 1 FROM journal_cloud_private.upload_devices WHERE user_id=p_owner AND key_fingerprint=p_candidate
      AND revoked_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    RETURN 'true'::jsonb;
  ELSIF p_operation='wrapper' THEN
    RETURN jsonb_build_object('vaultId',vault.vault_id,'wrapped',encode(vault.wrapped,'hex'),
      'fingerprint',encode(vault.key_digest,'hex'));
  END IF;

  WITH files AS (
    SELECT r.snapshot_id, r.created_at, r.ciphertext_bytes, u.encrypted_manifest_sha256
      FROM journal_cloud_private.verified_snapshot_objects v
      JOIN journal_cloud_private.snapshot_uploads u USING (user_id,snapshot_id)
      JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
      JOIN storage.objects o ON o.id=v.object_id AND o.bucket_id='journal-cloud-signed-practice'
        AND o.name=v.user_id::text || '/' || v.snapshot_id::text || '.bin'
        AND o.metadata->>'size'=r.ciphertext_bytes::text
      WHERE v.user_id=p_owner AND (p_snapshot IS NULL OR r.snapshot_id=p_snapshot)
        AND r.ciphertext_bytes BETWEEN 1 AND 2097152
      ORDER BY r.created_at DESC, r.snapshot_id DESC LIMIT 10
  ) SELECT CASE WHEN p_operation='versions' THEN
      coalesce(jsonb_agg(jsonb_build_object('snapshotId',snapshot_id,'createdAt',created_at,'bytes',ciphertext_bytes)
        ORDER BY created_at DESC,snapshot_id DESC),'[]'::jsonb)
    ELSE (SELECT jsonb_build_object('bytes',ciphertext_bytes,'sha256',encode(encrypted_manifest_sha256,'hex')) FROM files)
    END INTO result FROM files;
  IF result IS NULL THEN RAISE insufficient_privilege; END IF;
  RETURN result;
END;
$operation$;
REVOKE ALL ON FUNCTION public.journal_cloud_saved_note_device_operation(uuid,bytea,uuid,text,bytea,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_saved_note_device_operation(uuid,bytea,uuid,text,bytea,uuid) TO service_role;

SAVEPOINT device_checks;
DO $verify$
DECLARE
  qa constant uuid:='cec56f15-6a72-428a-bf78-a7ac123b701b';
  rpc constant regprocedure:='public.journal_cloud_saved_note_device_operation(uuid,bytea,uuid,text,bytea,uuid)'::regprocedure;
  sender bytea;
  receiver bytea:=extensions.gen_random_bytes(32);
  nonce uuid:=gen_random_uuid();
  wrapped_id uuid;
BEGIN
  IF has_function_privilege('anon',rpc,'EXECUTE') OR has_function_privilege('authenticated',rpc,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected device permissions'; END IF;
  SELECT first_device,vault_id INTO STRICT sender,wrapped_id FROM journal_cloud_private.vaults WHERE user_id=qa;
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge=nonce,prepare_challenge_expires_at=clock_timestamp()+interval '1 minute'
    WHERE user_id=qa AND key_fingerprint=sender AND revoked_at IS NULL;
  IF public.journal_cloud_saved_note_device_operation(qa,sender,nonce,'enroll',receiver) IS DISTINCT FROM 'true'::jsonb
    THEN RAISE EXCEPTION 'Pairing failed'; END IF;
  BEGIN
    PERFORM public.journal_cloud_saved_note_device_operation(qa,sender,nonce,'enroll',receiver);
    RAISE EXCEPTION 'Approval was reusable';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  nonce:=gen_random_uuid();
  UPDATE journal_cloud_private.upload_devices SET prepare_challenge=nonce,prepare_challenge_expires_at=clock_timestamp()+interval '1 minute'
    WHERE user_id=qa AND key_fingerprint=receiver;
  IF (public.journal_cloud_saved_note_device_operation(qa,receiver,nonce,'wrapper')->>'vaultId') IS DISTINCT FROM wrapped_id::text
    THEN RAISE EXCEPTION 'Receiver could not read its vault envelope'; END IF;
  nonce:=gen_random_uuid();
  UPDATE journal_cloud_private.upload_devices SET revoked_at=clock_timestamp(),prepare_challenge=nonce,
    prepare_challenge_expires_at=clock_timestamp()+interval '1 minute' WHERE user_id=qa AND key_fingerprint=receiver;
  BEGIN
    PERFORM public.journal_cloud_saved_note_device_operation(qa,receiver,nonce,'versions');
    RAISE EXCEPTION 'Revoked device accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$verify$;
ROLLBACK TO SAVEPOINT device_checks;
RELEASE SAVEPOINT device_checks;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_saved_note_device_operation(uuid,bytea,uuid,text,bytea,uuid)') IS NOT NULL AS saved_note_pairing_ready;
