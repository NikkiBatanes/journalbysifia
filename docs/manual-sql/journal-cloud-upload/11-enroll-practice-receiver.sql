-- Run manually in the siFia Supabase SQL Editor after step 10. No substitutions.
-- Enroll the receiving QA simulator and open a 15-minute window on the existing
-- test entitlement. The uploader's rehearsal access also uses that same expiry.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $receiver$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  snapshot constant uuid := 'bd9652de-6942-420a-811a-8fe5cfc81303';
  sender constant bytea := decode('2f4bc351fb425ccf83469b295959ce1b004945140e05356c536cba6faa5d99ef','hex');
  receiver constant bytea := decode('5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941','hex');
  quota_limit bigint;
BEGIN
  PERFORM 1 FROM auth.users WHERE id = qa AND email = 'test@sifia.app' AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the confirmed rehearsal identity'; END IF;
  SELECT storage_limit_bytes INTO STRICT quota_limit FROM public.journal_cloud_entitlements
    WHERE user_id = qa AND state = 'active' AND source_provider = 'revenuecat'
      AND source_environment = 'PRODUCTION' AND last_verified_at = timestamptz '2000-01-01 00:07:00+00' FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
      AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,'journal_cloud_private.upload_devices'::regclass))
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices
      WHERE user_id = qa AND key_fingerprint = sender AND revoked_at IS NULL)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa
      AND (key_fingerprint NOT IN (sender,receiver) OR revoked_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Rehearsal billing, triggers or enrolled devices differ from the expected fixture';
  END IF;
  IF (SELECT count(*) FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa) <> 1
    OR NOT EXISTS (
      SELECT 1 FROM journal_cloud_private.snapshot_reservations r
      JOIN journal_cloud_private.snapshot_uploads u USING (user_id,snapshot_id)
      JOIN journal_cloud_private.quota_accounts q USING (user_id)
      JOIN storage.objects o ON o.name = qa::text || '/' || snapshot::text || '.bin'
      JOIN storage.buckets b ON b.id = o.bucket_id
      WHERE r.user_id = qa AND r.snapshot_id = snapshot AND r.ciphertext_bytes = 1646
        AND q.allocated_bytes = quota_limit - 16384 + r.ciphertext_bytes AND u.key_fingerprint = sender
        AND b.id = 'journal-cloud-signed-practice' AND b.public IS FALSE AND o.metadata->>'size' = '1646'
    ) THEN RAISE EXCEPTION 'Expected the verified 1646-byte Pixel backup and quota reservation'; END IF;
  INSERT INTO journal_cloud_private.upload_devices (user_id,key_fingerprint) VALUES (qa,receiver)
    ON CONFLICT (user_id,key_fingerprint) DO NOTHING;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '15 minutes'
    WHERE user_id = qa;
END;
$receiver$;
COMMIT;
SELECT true AS practice_receiver_ready;
