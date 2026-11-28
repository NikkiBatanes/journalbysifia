-- Run manually in the siFia Supabase SQL Editor after the iOS interrupted-upload retry.
-- Checks only the three practice versions and their quota. Renews the marked QA
-- account for 15 minutes for the enrolled Pixel and iOS simulator. Safe to repeat
-- while this exact fixture exists. No object writes, schema changes or deletions.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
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
  -- An interrupted acknowledgement followed by a retry must leave exactly
  -- three files, each bound to one reservation and counted once in quota.
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'journal-cloud-signed-practice'
      AND split_part(name,'/',1) = qa::text) <> 3
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_uploads WHERE user_id = qa) <> 3
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_uploads u
      JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
      JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
        AND o.name = qa::text || '/' || u.snapshot_id::text || '.bin'
        AND o.metadata->>'size' = r.ciphertext_bytes::text
      WHERE u.user_id = qa) <> 3
    OR (SELECT sum(ciphertext_bytes) FROM journal_cloud_private.snapshot_reservations
      WHERE user_id = qa) IS DISTINCT FROM 5433::numeric
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts q
      JOIN public.journal_cloud_entitlements e USING (user_id)
      WHERE q.user_id = qa AND q.allocated_bytes = e.storage_limit_bytes - 16384 + 5433)
    OR NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'journal-cloud-signed-practice' AND public IS FALSE)
    THEN RAISE EXCEPTION 'Practice files, reservations or allocated quota differ from the expected retry result'; END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '15 minutes'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing marked practice entitlement'; END IF;
END;
$window$;

COMMIT;
SELECT true AS practice_retry_quota_verified, true AS practice_access_renewed;
