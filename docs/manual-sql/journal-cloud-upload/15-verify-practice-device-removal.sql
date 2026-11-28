-- Run the whole file manually in the siFia Supabase SQL Editor after Step 14.
-- The temporary entitlement and device changes are inside a savepoint.
-- Can run after the previous practice window expires. No substitutions needed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
SAVEPOINT device_removal_check;

DO $check$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  pixel constant bytea := decode('2f4bc351fb425ccf83469b295959ce1b004945140e05356c536cba6faa5d99ef','hex');
  iphone constant bytea := decode('5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941','hex');
  pixel_challenge uuid := gen_random_uuid();
  iphone_challenge uuid := gen_random_uuid();
  expected jsonb;
  received jsonb;
BEGIN
  PERFORM 1 FROM auth.users
    WHERE id = qa AND email = 'test@sifia.app' AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the confirmed practice account'; END IF;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,'journal_cloud_private.upload_devices'::regclass))
    THEN RAISE EXCEPTION 'Review billing sources or custom triggers before running the practice check'; END IF;

  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND state = 'active' AND source_provider = 'revenuecat'
      AND source_environment = 'PRODUCTION' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the marked practice entitlement'; END IF;

  UPDATE journal_cloud_private.upload_devices
    SET prepare_challenge = pixel_challenge, prepare_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = pixel AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the enrolled practice Pixel'; END IF;
  expected := public.journal_cloud_authorize_latest_practice_download(qa,pixel,pixel_challenge);
  IF expected->>'bytes' IS DISTINCT FROM '2141' OR expected->>'snapshotId' IS NULL OR expected->>'sha256' IS NULL
    THEN RAISE EXCEPTION 'Expected the previously verified photo backup'; END IF;

  -- Leave an unexpired, unused challenge in place while revoking the device.
  -- This isolates the effect of removing that device after a request has begun.
  pixel_challenge := gen_random_uuid();
  UPDATE journal_cloud_private.upload_devices
    SET prepare_challenge = pixel_challenge, prepare_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = pixel;
  UPDATE journal_cloud_private.upload_devices SET revoked_at = clock_timestamp()
    WHERE user_id = qa AND key_fingerprint = pixel;
  BEGIN
    PERFORM public.journal_cloud_authorize_practice_download(qa,pixel,pixel_challenge,(expected->>'snapshotId')::uuid);
    RAISE EXCEPTION 'Removed Pixel could still read its backup';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.journal_cloud_list_practice_backups(qa,pixel,pixel_challenge);
    RAISE EXCEPTION 'Removed Pixel could still list backup history';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE journal_cloud_private.upload_devices
    SET prepare_challenge = iphone_challenge, prepare_challenge_expires_at = clock_timestamp() + interval '2 minutes'
    WHERE user_id = qa AND key_fingerprint = iphone AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the enrolled practice iPhone'; END IF;
  received := public.journal_cloud_authorize_latest_practice_download(qa,iphone,iphone_challenge);
  IF received IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Other device lost access to the expected backup'; END IF;
END;
$check$;
ROLLBACK TO SAVEPOINT device_removal_check;
RELEASE SAVEPOINT device_removal_check;
SELECT true AS removed_device_read_denied, true AS removed_device_history_denied,
       true AS other_device_read_preserved;
COMMIT;
