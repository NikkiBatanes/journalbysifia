-- Run manually after creating and confirming the unused first-device test login.
-- Grants ONLY this empty QA login one hour of Journal Cloud eligibility for a
-- signed-in simulator test. No store charge. Never substitute another email.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $setup$
DECLARE
  qa uuid;
  marker constant timestamptz := '2000-01-01 00:27:00+00';
BEGIN
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'journal-first-device-qa-26@example.org'
    AND email_confirmed_at IS NOT NULL FOR UPDATE;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.journal_cloud_entitlements'::regclass
    AND NOT tgisinternal AND tgenabled <> 'D')
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.vaults WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa)
    THEN RAISE EXCEPTION 'Expected an unused first-device test account'; END IF;
  INSERT INTO public.journal_cloud_entitlements(user_id,state,source_provider,source_environment,last_verified_at,expires_at)
    VALUES (qa,'active','revenuecat','PRODUCTION',marker,clock_timestamp() + interval '1 hour')
    ON CONFLICT (user_id) DO UPDATE SET expires_at = excluded.expires_at
      WHERE journal_cloud_entitlements.last_verified_at = marker AND journal_cloud_entitlements.state = 'active'
        AND journal_cloud_entitlements.source_environment = 'PRODUCTION' AND journal_cloud_entitlements.source_provider = 'revenuecat';
  IF NOT FOUND THEN RAISE EXCEPTION 'Existing billing record requires review'; END IF;
END;
$setup$;
COMMIT;
SELECT EXISTS (SELECT 1 FROM public.journal_cloud_entitlements e JOIN auth.users u ON u.id = e.user_id
  WHERE u.email = 'journal-first-device-qa-26@example.org' AND e.last_verified_at = timestamptz '2000-01-01 00:27:00+00'
  AND e.expires_at > clock_timestamp()) AS first_device_rehearsal_ready;
