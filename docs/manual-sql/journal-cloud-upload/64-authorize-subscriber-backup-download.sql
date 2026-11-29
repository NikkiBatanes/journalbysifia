-- Run the full file as postgres after Step 63. The practice rows roll back.
-- The service verifies the device signature over the account, challenge and selected snapshot.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE FUNCTION public.journal_cloud_authorize_subscriber_download(
  p_owner uuid, p_fingerprint bytea, p_challenge uuid, p_snapshot uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $authorize$
DECLARE
  metadata jsonb;
BEGIN
  -- History and download share a single-use read challenge. The service checks
  -- distinct signatures for listing history and downloading an individual file.
  UPDATE journal_cloud_private.upload_devices d
    SET history_challenge = NULL, history_challenge_expires_at = NULL
    FROM journal_cloud_private.vaults v
    WHERE d.user_id = p_owner AND v.user_id = d.user_id AND d.key_fingerprint = p_fingerprint
      AND d.revoked_at IS NULL AND d.history_challenge = p_challenge AND d.history_challenge_expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.journal_cloud_entitlements WHERE user_id = p_owner FOR SHARE;
  IF NOT coalesce(journal_cloud_private.subscriber_backup_access(p_owner) IN ('active','recovery_only'), false) THEN
    RAISE insufficient_privilege;
  END IF;

  SELECT jsonb_build_object('bytes', r.ciphertext_bytes, 'sha256', encode(u.encrypted_manifest_sha256, 'hex'))
    INTO metadata FROM journal_cloud_private.snapshot_uploads u
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
    JOIN journal_cloud_private.verified_snapshot_objects verified USING (user_id,snapshot_id)
    JOIN storage.objects o ON o.id = verified.object_id AND o.bucket_id = 'journal-cloud-backups'
      AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
      AND o.metadata->>'size' = r.ciphertext_bytes::text
    JOIN storage.buckets b ON b.id = o.bucket_id AND b.public IS FALSE
    WHERE u.user_id = p_owner AND u.snapshot_id = p_snapshot AND r.ciphertext_bytes BETWEEN 1 AND 2097152;
  RETURN metadata;
END;
$authorize$;
REVOKE ALL ON FUNCTION public.journal_cloud_authorize_subscriber_download(uuid,bytea,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_authorize_subscriber_download(uuid,bytea,uuid,uuid) TO service_role;

SAVEPOINT fixture;
DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  phone bytea := extensions.gen_random_bytes(32);
  digest bytea := extensions.gen_random_bytes(32);
  challenge uuid;
  snapshot uuid := gen_random_uuid();
  observed timestamptz := statement_timestamp();
  fn regprocedure := 'public.journal_cloud_authorize_subscriber_download(uuid,bytea,uuid,uuid)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
    OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected download permissions'; END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass, 'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass,'public.journal_cloud_billing_events'::regclass,
      'public.journal_cloud_webhook_inbox'::regclass,'journal_cloud_private.upload_devices'::regclass,
      'journal_cloud_private.vaults'::regclass,'journal_cloud_private.quota_accounts'::regclass,
      'journal_cloud_private.snapshot_reservations'::regclass,'journal_cloud_private.snapshot_uploads'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN RAISE EXCEPTION 'Review unexpected fixture triggers'; END IF;
  INSERT INTO auth.users(id) VALUES (account);
  INSERT INTO journal_cloud_private.vaults(user_id,vault_id,first_device,registration_challenge,wrapped,key_digest,recovery_verifier)
    VALUES (account,gen_random_uuid(),phone,gen_random_uuid(),decode('01','hex') || extensions.gen_random_bytes(72),
      extensions.gen_random_bytes(32),extensions.gen_random_bytes(32));
  INSERT INTO journal_cloud_private.upload_devices(user_id,key_fingerprint) VALUES (account,phone);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('e',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed + interval '1 month',observed);
  challenge := public.journal_cloud_begin_subscriber_upload(account,phone);
  PERFORM public.journal_cloud_reserve_subscriber_backup(account,phone,challenge,snapshot,1024,digest);
  challenge := public.journal_cloud_begin_subscriber_history(account,phone);
  IF public.journal_cloud_authorize_subscriber_download(account,phone,challenge,snapshot) IS NOT NULL THEN
    RAISE EXCEPTION 'Unconfirmed backup was downloadable';
  END IF;
  BEGIN
    PERFORM public.journal_cloud_authorize_subscriber_download(account,phone,challenge,snapshot);
    RAISE EXCEPTION 'Consumed challenge was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  challenge := public.journal_cloud_begin_subscriber_history(account,phone);
  UPDATE journal_cloud_private.upload_devices SET revoked_at = observed WHERE user_id = account;
  BEGIN
    PERFORM public.journal_cloud_authorize_subscriber_download(account,phone,challenge,snapshot);
    RAISE EXCEPTION 'Revoked device retained download access';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$checks$;
ROLLBACK TO SAVEPOINT fixture;
RELEASE SAVEPOINT fixture;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT to_regprocedure('public.journal_cloud_authorize_subscriber_download(uuid,bytea,uuid,uuid)')
  IS NOT NULL AS subscriber_backup_download_ready;
