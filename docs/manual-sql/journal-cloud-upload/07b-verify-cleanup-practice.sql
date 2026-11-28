-- Manually run after the reservation check, or to close an interrupted test.
-- The same iOS QA public fingerprint is already filled in.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $finish$
DECLARE
  fingerprint text := '5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941';
  qa uuid;
  storage_limit bigint;
  allocated bigint;
  reservations integer;
  snapshots integer;
  reserved_bytes bigint;
BEGIN
  IF fingerprint !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Paste the public test device fingerprint'; END IF;
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'test@sifia.app' FOR UPDATE;
  SELECT storage_limit_bytes INTO STRICT storage_limit FROM public.journal_cloud_entitlements
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00'
      AND expires_at IS NOT NULL FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
     OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa AND key_fingerprint <> decode(fingerprint,'hex'))
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
       AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,
         'journal_cloud_private.quota_accounts'::regclass, 'journal_cloud_private.upload_devices'::regclass,
         'journal_cloud_private.snapshot_reservations'::regclass, 'journal_cloud_private.snapshot_uploads'::regclass)) THEN
    RAISE EXCEPTION 'Unexpected enrollment, billing or triggers. Cleanup stopped.';
  END IF;
  PERFORM 1 FROM journal_cloud_private.upload_devices
    WHERE user_id = qa AND key_fingerprint = decode(fingerprint,'hex') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Test device did not match'; END IF;
  SELECT allocated_bytes INTO STRICT allocated FROM journal_cloud_private.quota_accounts WHERE user_id = qa FOR UPDATE;
  SELECT count(*), coalesce(sum(ciphertext_bytes),0) INTO reservations,reserved_bytes
    FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa;
  SELECT count(*) INTO snapshots FROM journal_cloud_private.snapshot_uploads
    WHERE user_id = qa AND key_fingerprint = decode(fingerprint,'hex');
  IF reservations <> snapshots OR reserved_bytes > 16384 OR allocated <> storage_limit - 16384 + reserved_bytes THEN
    RAISE EXCEPTION 'Reservation accounting differs from the rehearsal fixture. Cleanup stopped.';
  END IF;

  -- With this account locked, remove only the marked rehearsal and its
  -- dependent preparation metadata. No storage objects are created by 07.
  DELETE FROM journal_cloud_private.quota_accounts WHERE user_id = qa;
  DELETE FROM journal_cloud_private.upload_devices WHERE user_id = qa AND key_fingerprint = decode(fingerprint,'hex');
  DELETE FROM public.journal_cloud_entitlements WHERE user_id = qa;
  PERFORM set_config('journal_qa.reservations',reservations::text,true);
  PERFORM set_config('journal_qa.bytes',reserved_bytes::text,true);
END;
$finish$;
SELECT current_setting('journal_qa.reservations')::integer AS distinct_snapshots,
       current_setting('journal_qa.bytes')::bigint AS reserved_bytes,
       current_setting('journal_qa.reservations')::integer = 1 AS one_signed_reservation_observed;
COMMIT;
