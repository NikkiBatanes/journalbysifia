-- Run the whole file manually as postgres after Step 62.
-- Only the upload service may confirm a file, after reading its ciphertext back.
-- The synthetic test reserves bytes for a loginless account and rolls back its rows.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE FUNCTION public.journal_cloud_confirm_subscriber_upload(
  p_owner uuid, p_fingerprint bytea, p_snapshot uuid, p_verified_bytes bigint, p_verified_sha256 bytea
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $confirm$
DECLARE
  stored_id uuid;
  recorded_id uuid;
BEGIN
  PERFORM 1 FROM journal_cloud_private.upload_devices d JOIN journal_cloud_private.vaults v USING (user_id)
    WHERE d.user_id = p_owner AND d.key_fingerprint = p_fingerprint AND d.revoked_at IS NULL
    FOR SHARE OF d, v;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.journal_cloud_entitlements WHERE user_id = p_owner FOR SHARE;
  IF journal_cloud_private.subscriber_backup_access(p_owner) IS DISTINCT FROM 'active' THEN
    RAISE insufficient_privilege;
  END IF;

  SELECT o.id INTO stored_id FROM journal_cloud_private.snapshot_uploads u
    JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
    JOIN storage.objects o ON o.bucket_id = 'journal-cloud-backups'
      AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
    JOIN storage.buckets b ON b.id = o.bucket_id AND b.public IS FALSE
    WHERE u.user_id = p_owner AND u.snapshot_id = p_snapshot AND u.key_fingerprint = p_fingerprint
      AND r.ciphertext_bytes = p_verified_bytes AND p_verified_bytes BETWEEN 1 AND 2097152
      AND u.encrypted_manifest_sha256 = p_verified_sha256 AND o.metadata->>'size' = p_verified_bytes::text
    FOR SHARE OF u, r, o, b;
  IF NOT FOUND THEN RAISE invalid_parameter_value; END IF;
  INSERT INTO journal_cloud_private.verified_snapshot_objects (user_id,snapshot_id,object_id)
    VALUES (p_owner,p_snapshot,stored_id) ON CONFLICT (user_id,snapshot_id) DO NOTHING;
  SELECT object_id INTO STRICT recorded_id FROM journal_cloud_private.verified_snapshot_objects
    WHERE user_id = p_owner AND snapshot_id = p_snapshot;
  IF recorded_id IS DISTINCT FROM stored_id THEN RAISE invalid_parameter_value; END IF;
  RETURN p_snapshot;
END;
$confirm$;
REVOKE ALL ON FUNCTION public.journal_cloud_confirm_subscriber_upload(uuid,bytea,uuid,bigint,bytea)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_confirm_subscriber_upload(uuid,bytea,uuid,bigint,bytea) TO service_role;

SAVEPOINT fixture;
DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  phone bytea := extensions.gen_random_bytes(32);
  digest bytea := extensions.gen_random_bytes(32);
  challenge uuid;
  snapshot uuid := gen_random_uuid();
  observed timestamptz := statement_timestamp();
  fn regprocedure := 'public.journal_cloud_confirm_subscriber_upload(uuid,bytea,uuid,bigint,bytea)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
    OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected confirmation permissions'; END IF;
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
  BEGIN
    PERFORM public.journal_cloud_confirm_subscriber_upload(account,phone,snapshot,1024,digest);
    RAISE EXCEPTION 'Reservation without a stored file appeared complete';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  IF EXISTS (SELECT FROM journal_cloud_private.verified_snapshot_objects WHERE user_id = account) THEN
    RAISE EXCEPTION 'Unexpected file confirmation';
  END IF;
END;
$checks$;
ROLLBACK TO SAVEPOINT fixture;
RELEASE SAVEPOINT fixture;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT to_regprocedure('public.journal_cloud_confirm_subscriber_upload(uuid,bytea,uuid,bigint,bytea)')
  IS NOT NULL AS subscriber_backup_confirmation_ready;
