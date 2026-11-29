-- Run the whole file once as postgres after Step 57. All test rows roll back.
-- Adds two server-only operations for the ten most recent verified customer backups.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $baseline$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid =
      'public.journal_cloud_subscriber_backup_access()'::regprocedure) IS DISTINCT FROM 'd11a9cf18bbf2fc01e77153c1eddf737'
    THEN RAISE EXCEPTION 'Subscriber access definition changed. Review Step 57 before applying.'; END IF;
END;
$baseline$;

-- Share Step 57's billing decision with the trusted service. The mobile RPC
-- still obtains its account from the signed-in session.
CREATE FUNCTION journal_cloud_private.subscriber_backup_access(p_owner uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = ''
AS $access$
  SELECT coalesce((
    SELECT CASE
      WHEN e.state = 'active' AND s.authoritative_active
        AND (e.expires_at IS NULL OR e.expires_at > statement_timestamp()) THEN 'active'
      WHEN e.state = 'inactive' AND NOT s.authoritative_active AND
        journal_cloud_private.ordinary_expiry_recovery_deadline(e.user_id) > statement_timestamp()
        THEN 'recovery_only'
      ELSE 'inactive' END
    FROM public.journal_cloud_entitlements e
    JOIN public.journal_cloud_entitlement_sources s ON s.owner_user_id = e.user_id
      AND s.provider = e.source_provider AND s.environment = e.source_environment
      AND s.last_verified_at = e.last_verified_at
      AND s.authoritative_expires_at IS NOT DISTINCT FROM e.expires_at
    JOIN public.journal_cloud_billing_events b ON b.provider = s.provider AND b.environment = s.environment
      AND b.external_event_id = s.last_event_id AND b.owner_user_id = e.user_id
      AND b.processed_at = s.last_verified_at AND b.authoritative_active = s.authoritative_active
      AND b.authoritative_expires_at IS NOT DISTINCT FROM s.authoritative_expires_at
    JOIN public.journal_cloud_webhook_inbox i ON i.provider = b.provider AND i.environment = b.environment
      AND i.external_event_id = b.external_event_id
    WHERE e.user_id = p_owner AND e.source_provider = 'revenuecat'
      AND e.source_environment = 'PRODUCTION' AND s.external_customer_id = e.user_id::text
      AND s.entitlement_lookup_key = 'journal_cloud'
      AND b.disposition = 'reconcile' AND i.disposition = 'reconcile'
      AND i.payload_sha256 = b.payload_sha256 AND i.processed_at = b.processed_at
  ), 'inactive')
$access$;
REVOKE ALL ON FUNCTION journal_cloud_private.subscriber_backup_access(uuid) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.journal_cloud_subscriber_backup_access()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$ SELECT journal_cloud_private.subscriber_backup_access(auth.uid()) $$;

ALTER TABLE journal_cloud_private.upload_devices
  ADD COLUMN history_challenge uuid,
  ADD COLUMN history_challenge_expires_at timestamptz;

CREATE FUNCTION public.journal_cloud_begin_subscriber_history(p_owner uuid, p_fingerprint bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $begin_history$
DECLARE
  device journal_cloud_private.upload_devices%ROWTYPE;
BEGIN
  IF journal_cloud_private.subscriber_backup_access(p_owner) NOT IN ('active','recovery_only')
    THEN RAISE insufficient_privilege; END IF;
  SELECT d.* INTO device FROM journal_cloud_private.upload_devices d
    JOIN journal_cloud_private.vaults v USING (user_id)
    WHERE d.user_id = p_owner AND d.key_fingerprint = p_fingerprint AND d.revoked_at IS NULL
    FOR UPDATE OF d;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF device.history_challenge IS NOT NULL AND device.history_challenge_expires_at > clock_timestamp()
    THEN RETURN device.history_challenge; END IF;
  UPDATE journal_cloud_private.upload_devices
    SET history_challenge = gen_random_uuid(), history_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = p_owner AND key_fingerprint = p_fingerprint RETURNING history_challenge INTO device.history_challenge;
  RETURN device.history_challenge;
END;
$begin_history$;

CREATE FUNCTION public.journal_cloud_list_subscriber_backups(p_owner uuid, p_fingerprint bytea, p_challenge uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $list$
DECLARE
  versions jsonb;
BEGIN
  IF journal_cloud_private.subscriber_backup_access(p_owner) NOT IN ('active','recovery_only')
    THEN RAISE insufficient_privilege; END IF;
  UPDATE journal_cloud_private.upload_devices d
    SET history_challenge = NULL, history_challenge_expires_at = NULL
    FROM journal_cloud_private.vaults v
    WHERE d.user_id = p_owner AND v.user_id = d.user_id AND d.key_fingerprint = p_fingerprint
      AND d.revoked_at IS NULL AND d.history_challenge = p_challenge AND d.history_challenge_expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('snapshotId', h.snapshot_id, 'createdAt', h.created_at,
      'bytes', h.ciphertext_bytes) ORDER BY h.created_at DESC, h.snapshot_id DESC), '[]'::jsonb)
    INTO versions FROM (
      SELECT r.snapshot_id, r.created_at, r.ciphertext_bytes
        FROM journal_cloud_private.verified_snapshot_objects v
        JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
        JOIN storage.objects o ON o.id = v.object_id AND o.bucket_id = 'journal-cloud-backups'
          AND o.name = v.user_id::text || '/' || v.snapshot_id::text || '.bin'
          AND o.metadata->>'size' = r.ciphertext_bytes::text
        JOIN storage.buckets b ON b.id = o.bucket_id AND b.public IS FALSE
        WHERE v.user_id = p_owner AND r.ciphertext_bytes > 0
        ORDER BY r.created_at DESC, r.snapshot_id DESC LIMIT 10
    ) h;
  RETURN versions;
END;
$list$;

REVOKE ALL ON FUNCTION public.journal_cloud_begin_subscriber_history(uuid,bytea),
  public.journal_cloud_list_subscriber_backups(uuid,bytea,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_begin_subscriber_history(uuid,bytea),
  public.journal_cloud_list_subscriber_backups(uuid,bytea,uuid) TO service_role;

SAVEPOINT history_checks;
DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  phone bytea := extensions.gen_random_bytes(32);
  challenge uuid;
  observed timestamptz := statement_timestamp();
  fn regprocedure;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.journal_cloud_begin_subscriber_history(uuid,bytea)'::regprocedure,
    'public.journal_cloud_list_subscriber_backups(uuid,bytea,uuid)'::regprocedure] LOOP
    IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
      OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected history permissions'; END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass, 'journal_cloud_private.upload_devices'::regclass, 'journal_cloud_private.vaults'::regclass,'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass,'public.journal_cloud_billing_events'::regclass,
      'public.journal_cloud_webhook_inbox'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN RAISE EXCEPTION 'Review unexpected billing or Auth trigger'; END IF;
  INSERT INTO auth.users(id) VALUES (account);
  INSERT INTO journal_cloud_private.vaults(user_id,vault_id,first_device,registration_challenge,wrapped,key_digest,recovery_verifier)
    VALUES (account,gen_random_uuid(),phone,gen_random_uuid(),decode('01','hex') || extensions.gen_random_bytes(72),
      extensions.gen_random_bytes(32),extensions.gen_random_bytes(32));
  INSERT INTO journal_cloud_private.upload_devices(user_id,key_fingerprint) VALUES (account,phone);
  BEGIN
    PERFORM public.journal_cloud_begin_subscriber_history(account,phone);
    RAISE EXCEPTION 'Account without verified billing received a challenge';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;

  PERFORM public.reconcile_journal_cloud_entitlement(account::text,repeat('e',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed + interval '1 month',observed);
  PERFORM set_config('request.jwt.claim.sub',account::text,true);
  IF public.journal_cloud_subscriber_backup_access() IS DISTINCT FROM 'active'
    THEN RAISE EXCEPTION 'Mobile status changed'; END IF;
  challenge := public.journal_cloud_begin_subscriber_history(account,phone);
  IF challenge IS NULL OR public.journal_cloud_begin_subscriber_history(account,phone) IS DISTINCT FROM challenge
    THEN RAISE EXCEPTION 'Challenge retry failed'; END IF;
  IF public.journal_cloud_list_subscriber_backups(account,phone,challenge) IS DISTINCT FROM '[]'::jsonb
    THEN RAISE EXCEPTION 'New account had visible backups'; END IF;
  BEGIN
    PERFORM public.journal_cloud_list_subscriber_backups(account,phone,challenge);
    RAISE EXCEPTION 'Consumed challenge was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-prior',repeat('a',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',account,account::text,NULL,observed,true,observed,observed);
  PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-expired',repeat('b',64),'EXPIRATION','reconcile',
    'verified_ordinary_expiry','PRODUCTION',account,account::text,NULL,observed,false,observed,observed);
  IF public.journal_cloud_subscriber_backup_access() IS DISTINCT FROM 'recovery_only'
    THEN RAISE EXCEPTION 'Recovery window missing'; END IF;
  challenge := public.journal_cloud_begin_subscriber_history(account,phone);
  IF public.journal_cloud_list_subscriber_backups(account,phone,challenge) IS DISTINCT FROM '[]'::jsonb
    THEN RAISE EXCEPTION 'History unavailable during recovery'; END IF;
  challenge := public.journal_cloud_begin_subscriber_history(account,phone);
  UPDATE journal_cloud_private.upload_devices SET revoked_at = observed WHERE user_id = account;
  BEGIN
    PERFORM public.journal_cloud_list_subscriber_backups(account,phone,challenge);
    RAISE EXCEPTION 'Removed phone retained history access';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$checks$;
ROLLBACK TO SAVEPOINT history_checks;
RELEASE SAVEPOINT history_checks;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_list_subscriber_backups(uuid,bytea,uuid)') IS NOT NULL AS subscriber_backup_history_ready;
