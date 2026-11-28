-- Run the entire file manually in the siFia SQL Editor. No substitutions.
-- The public fingerprint is from the signed-in iOS QA simulator. This opens a 15-minute test window.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $enroll$
DECLARE
  fingerprint text := '5d1f89bc9784146f00f5daec98379c0e5cacebf4ce9e207e1a122d90f6991941';
  qa uuid;
  storage_limit bigint;
BEGIN
  IF fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Paste the 64-character public device fingerprint from the practice screen';
  END IF;
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'test@sifia.app' FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = qa)
     OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
     OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa)
     OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa)
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
       AND tgrelid IN ('public.journal_cloud_entitlements'::regclass,
         'journal_cloud_private.quota_accounts'::regclass, 'journal_cloud_private.upload_devices'::regclass,
         'journal_cloud_private.snapshot_reservations'::regclass, 'journal_cloud_private.snapshot_uploads'::regclass)) THEN
    RAISE EXCEPTION 'This test account already has Cloud billing, quota or device records, or the tables have custom triggers. Enrollment stopped.';
  END IF;
  INSERT INTO public.journal_cloud_entitlements
    (user_id,state,source_provider,source_environment,last_verified_at,expires_at)
    VALUES (qa,'active','revenuecat','PRODUCTION',timestamptz '2000-01-01 00:07:00+00',
            clock_timestamp() + interval '15 minutes')
    RETURNING storage_limit_bytes INTO storage_limit;
  INSERT INTO journal_cloud_private.quota_accounts(user_id,allocated_bytes)
    VALUES (qa, storage_limit - 16384);
  INSERT INTO journal_cloud_private.upload_devices(user_id,key_fingerprint)
    VALUES (qa,decode(fingerprint,'hex'));
END;
$enroll$;
COMMIT;
SELECT true AS practice_device_enrolled;
