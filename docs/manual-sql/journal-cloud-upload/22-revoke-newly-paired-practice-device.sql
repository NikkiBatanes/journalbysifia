-- Run the whole file manually in the siFia Supabase SQL Editor after the new
-- practice simulator has paired and recovered the vault. Retires that one test
-- installation and gives the two original test devices a 15-minute window.
-- Safe to repeat for this three-device fixture. Preserves the revocation record.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $retire$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  sender constant bytea := decode('2f4bc351fb425ccf83469b295959ce1b004945140e05356c536cba6faa5d99ef','hex');
  receiver constant bytea := decode('5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941','hex');
  replacement constant bytea := decode('b84a8a0e6b72ab9dcdff61996091b5cc7ea98cd5e1e63c1ae5a8b7d3f9d2a5ed','hex');
BEGIN
  PERFORM 1 FROM auth.users WHERE id = qa AND email = 'test@sifia.app' AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the confirmed practice account'; END IF;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,'journal_cloud_private.upload_devices'::regclass))
    OR (SELECT count(*) FROM journal_cloud_private.upload_devices WHERE user_id = qa) <> 3
    OR (SELECT count(*) FROM journal_cloud_private.upload_devices WHERE user_id = qa AND revoked_at IS NULL
        AND key_fingerprint IN (sender,receiver)) <> 2
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa AND key_fingerprint = replacement)
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.practice_vault_recovery WHERE user_id = qa)
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa) <> 4 THEN
    RAISE EXCEPTION 'Billing, devices or reservations differ from the four-version practice setup';
  END IF;
  -- An interrupted acknowledgement followed by a retry must leave exactly
  -- four files, each bound to one reservation and counted once in quota.
  IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'journal-cloud-signed-practice'
      AND split_part(name,'/',1) = qa::text) <> 4
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_uploads WHERE user_id = qa) <> 4
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_uploads u
      JOIN journal_cloud_private.snapshot_reservations r USING (user_id,snapshot_id)
      JOIN storage.objects o ON o.bucket_id = 'journal-cloud-signed-practice'
        AND o.name = qa::text || '/' || u.snapshot_id::text || '.bin'
        AND o.metadata->>'size' = r.ciphertext_bytes::text
      WHERE u.user_id = qa) <> 4
    OR (SELECT sum(ciphertext_bytes) FROM journal_cloud_private.snapshot_reservations
      WHERE user_id = qa) IS DISTINCT FROM 1930560::numeric
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_reservations
      WHERE user_id = qa AND ciphertext_bytes = 1925127) <> 1
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts q
      JOIN public.journal_cloud_entitlements e USING (user_id)
      WHERE q.user_id = qa AND q.allocated_bytes = e.storage_limit_bytes - 2097152 + 1930560)
    OR NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'journal-cloud-signed-practice' AND public IS FALSE
      AND file_size_limit = 2097152 AND allowed_mime_types = ARRAY['application/octet-stream']::text[])
    THEN RAISE EXCEPTION 'Practice files, reservations or allocated quota differ from the expected retry result'; END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '15 minutes'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION'
      AND source_provider = 'revenuecat' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing marked practice entitlement'; END IF;
  UPDATE journal_cloud_private.upload_devices
    SET revoked_at = COALESCE(revoked_at, clock_timestamp()),
        prepare_challenge = NULL, prepare_challenge_expires_at = NULL
    WHERE user_id = qa AND key_fingerprint = replacement;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the newly paired simulator'; END IF;
  IF EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa AND key_fingerprint = replacement
    AND (revoked_at IS NULL OR prepare_challenge IS NOT NULL OR prepare_challenge_expires_at IS NOT NULL))
    OR (SELECT count(*) FROM journal_cloud_private.upload_devices WHERE user_id = qa AND revoked_at IS NULL
      AND key_fingerprint IN (sender,receiver)) <> 2 THEN
    RAISE EXCEPTION 'Practice device retirement check failed';
  END IF;
END;
$retire$;

COMMIT;
SELECT true AS newly_paired_practice_device_revoked, true AS original_practice_devices_ready;
