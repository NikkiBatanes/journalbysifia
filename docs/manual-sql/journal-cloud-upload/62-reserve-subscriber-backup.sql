-- Run once as postgres in siFia Supabase after Step 61.
-- The server must verify the session, device signature and ciphertext before
-- calling the reservation RPC. These functions never read or write backup files.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $baseline$
BEGIN
  IF NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'journal-cloud-backups'
      AND name = id AND public IS FALSE AND file_size_limit = 2097152
      AND allowed_mime_types = ARRAY['application/octet-stream']::text[]) THEN
    RAISE EXCEPTION 'Review the Step 61 subscriber bucket configuration';
  END IF;
END;
$baseline$;

ALTER TABLE journal_cloud_private.upload_devices
  ADD COLUMN subscriber_upload_challenge uuid,
  ADD COLUMN subscriber_upload_deadline timestamptz;

CREATE FUNCTION public.journal_cloud_begin_subscriber_upload(p_owner uuid, p_fingerprint bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $issue$
DECLARE
  challenge uuid;
  deadline timestamptz;
BEGIN
  IF journal_cloud_private.subscriber_backup_access(p_owner) IS DISTINCT FROM 'active' THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT d.subscriber_upload_challenge, d.subscriber_upload_deadline INTO challenge, deadline
    FROM journal_cloud_private.upload_devices d JOIN journal_cloud_private.vaults v USING (user_id)
    WHERE d.user_id = p_owner AND d.key_fingerprint = p_fingerprint AND d.revoked_at IS NULL
    FOR UPDATE OF d;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF challenge IS NOT NULL AND deadline > clock_timestamp() THEN RETURN challenge; END IF;
  UPDATE journal_cloud_private.upload_devices
    SET subscriber_upload_challenge = gen_random_uuid(), subscriber_upload_deadline = clock_timestamp() + interval '2 minutes'
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint
    RETURNING subscriber_upload_challenge INTO challenge;
  RETURN challenge;
END;
$issue$;

CREATE FUNCTION public.journal_cloud_reserve_subscriber_backup(p_owner uuid, p_fingerprint bytea,
  p_challenge uuid, p_snapshot uuid, p_bytes bigint, p_manifest_sha256 bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $reserve$
DECLARE
  deadline timestamptz;
BEGIN
  IF p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 2097152 OR p_snapshot IS NULL
      OR octet_length(p_manifest_sha256) IS DISTINCT FROM 32 THEN
    RAISE invalid_parameter_value;
  END IF;
  SELECT d.subscriber_upload_deadline INTO deadline FROM journal_cloud_private.upload_devices d
    JOIN journal_cloud_private.vaults v USING (user_id)
    WHERE d.user_id = p_owner AND d.key_fingerprint = p_fingerprint AND d.revoked_at IS NULL
      AND d.subscriber_upload_challenge = p_challenge
    FOR UPDATE OF d FOR SHARE OF v;
  IF NOT FOUND OR deadline IS NULL OR deadline <= clock_timestamp() THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.journal_cloud_entitlements WHERE user_id = p_owner FOR SHARE;
  IF journal_cloud_private.subscriber_backup_access(p_owner) IS DISTINCT FROM 'active' THEN
    RAISE insufficient_privilege;
  END IF;
  -- Reuses the serialized quota accounting and immutable ID/device/digest binding.
  PERFORM journal_cloud_private.prepare_snapshot_for_owner(p_owner,p_fingerprint,p_snapshot,p_bytes,p_manifest_sha256);
  IF deadline <= clock_timestamp() THEN RAISE insufficient_privilege; END IF;
  UPDATE journal_cloud_private.upload_devices SET subscriber_upload_challenge = NULL, subscriber_upload_deadline = NULL
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint;
  RETURN p_snapshot;
END;
$reserve$;

REVOKE ALL ON FUNCTION public.journal_cloud_begin_subscriber_upload(uuid,bytea),
  public.journal_cloud_reserve_subscriber_backup(uuid,bytea,uuid,uuid,bigint,bytea) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_begin_subscriber_upload(uuid,bytea),
  public.journal_cloud_reserve_subscriber_backup(uuid,bytea,uuid,uuid,bigint,bytea) TO service_role;

SAVEPOINT reservation_checks;
DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  phone bytea := extensions.gen_random_bytes(32);
  digest bytea := extensions.gen_random_bytes(32);
  snapshot uuid := gen_random_uuid();
  challenge uuid;
  observed timestamptz := statement_timestamp();
  fn regprocedure;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.journal_cloud_begin_subscriber_upload(uuid,bytea)'::regprocedure,
    'public.journal_cloud_reserve_subscriber_backup(uuid,bytea,uuid,uuid,bigint,bytea)'::regprocedure] LOOP
    IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
      OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected upload permissions'; END IF;
  END LOOP;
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
  BEGIN
    PERFORM public.journal_cloud_begin_subscriber_upload(account,phone);
    RAISE EXCEPTION 'Unpaid account received upload challenge';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('e',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed + interval '1 month',observed);
  challenge := public.journal_cloud_begin_subscriber_upload(account,phone);
  IF public.journal_cloud_begin_subscriber_upload(account,phone) IS DISTINCT FROM challenge THEN
    RAISE EXCEPTION 'Pending challenge changed on retry'; END IF;
  BEGIN
    PERFORM public.journal_cloud_reserve_subscriber_backup(account,phone,challenge,snapshot,2097153,digest);
    RAISE EXCEPTION 'Oversize reservation accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  PERFORM public.journal_cloud_reserve_subscriber_backup(account,phone,challenge,snapshot,1024,digest);
  BEGIN
    PERFORM public.journal_cloud_reserve_subscriber_backup(account,phone,challenge,snapshot,1024,digest);
    RAISE EXCEPTION 'Consumed challenge was reused';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  challenge := public.journal_cloud_begin_subscriber_upload(account,phone);
  BEGIN
    PERFORM public.journal_cloud_reserve_subscriber_backup(account,phone,challenge,snapshot,1024,extensions.gen_random_bytes(32));
    RAISE EXCEPTION 'Changed digest accepted on retry';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  PERFORM public.journal_cloud_reserve_subscriber_backup(account,phone,challenge,snapshot,1024,digest);
  IF (SELECT allocated_bytes FROM journal_cloud_private.quota_accounts WHERE user_id = account) IS DISTINCT FROM 1024::bigint
    THEN RAISE EXCEPTION 'Retry changed quota'; END IF;
  challenge := public.journal_cloud_begin_subscriber_upload(account,phone);
  UPDATE journal_cloud_private.upload_devices SET revoked_at = observed WHERE user_id = account;
  BEGIN
    PERFORM public.journal_cloud_reserve_subscriber_backup(account,phone,challenge,gen_random_uuid(),1,digest);
    RAISE EXCEPTION 'Revoked phone reserved space';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE journal_cloud_private.upload_devices SET revoked_at = NULL WHERE user_id = account;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-expired',repeat('f',64),'EXPIRATION','reconcile',
    'verified_ordinary_expiry','PRODUCTION',account,account::text,NULL,observed,false,observed,observed);
  BEGIN
    PERFORM public.journal_cloud_reserve_subscriber_backup(account,phone,challenge,gen_random_uuid(),1,digest);
    RAISE EXCEPTION 'Inactive subscriber reserved space with an outstanding challenge';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$checks$;
ROLLBACK TO SAVEPOINT reservation_checks;
RELEASE SAVEPOINT reservation_checks;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT to_regprocedure('public.journal_cloud_reserve_subscriber_backup(uuid,bytea,uuid,uuid,bigint,bytea)')
  IS NOT NULL AS subscriber_backup_reservation_ready;
