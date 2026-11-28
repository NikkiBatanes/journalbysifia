-- Run once after Step 35. Simulate one hour remaining in the Android QA
-- account's restore window. Step 37 removes only these marked billing fixtures.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $open$
DECLARE
  qa uuid;
  end_time timestamptz := statement_timestamp() - interval '2159 hours';
  event_prefix constant text := 'practice-expiry-36-';
BEGIN
  SELECT e.user_id INTO STRICT qa FROM public.journal_cloud_entitlements e
    JOIN auth.users a ON a.id = e.user_id WHERE a.email = 'journal-first-android-qa-31@example.org'
    AND a.email_confirmed_at IS NOT NULL AND e.state = 'active' AND e.source_environment = 'PRODUCTION'
    AND e.source_provider = 'revenuecat' AND e.last_verified_at = timestamptz '2000-01-01 00:31:00+00'
    FOR UPDATE OF e;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.verified_snapshot_objects WHERE user_id = qa) THEN
    RAISE EXCEPTION 'Expected the isolated first-phone practice account with verified backups and no billing source';
  END IF;
  PERFORM public.reconcile_journal_cloud_entitlement(event_prefix || qa || '-1',repeat('a',64),'RENEWAL',
    'reconcile','journal_cloud_event','PRODUCTION',qa,qa::text,'journal_cloud:monthly',
    end_time - interval '1 month',true,end_time,end_time - interval '1 month');
  PERFORM public.reconcile_journal_cloud_entitlement(event_prefix || qa || '-2',repeat('b',64),'EXPIRATION',
    'reconcile','verified_ordinary_expiry','PRODUCTION',qa,qa::text,'journal_cloud:monthly',
    end_time,false,end_time,end_time);
  IF journal_cloud_private.ordinary_expiry_recovery_deadline(qa) IS DISTINCT FROM end_time + interval '2160 hours' THEN
    RAISE EXCEPTION 'The practice window did not open';
  END IF;
END;
$open$;
COMMIT;
SELECT EXISTS (SELECT 1 FROM auth.users WHERE email = 'journal-first-android-qa-31@example.org'
  AND journal_cloud_private.ordinary_expiry_recovery_deadline(id) > clock_timestamp()) AS pixel_expired_restore_window_ready;
