-- Run only after the on-device test, or to close the Step 36 window early.
-- This restores the expired QA-only billing marker and removes the two artificial
-- events; no backup, reservation, device enrollment or customer record is deleted.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $close$
DECLARE
  qa uuid;
  events text[];
BEGIN
  SELECT e.user_id INTO STRICT qa FROM public.journal_cloud_entitlements e JOIN auth.users a ON a.id = e.user_id
    WHERE a.email = 'journal-first-android-qa-31@example.org' AND a.email_confirmed_at IS NOT NULL
      AND e.state = 'inactive' AND e.source_environment = 'PRODUCTION' AND e.source_provider = 'revenuecat'
    FOR UPDATE OF e;
  events := ARRAY['practice-expiry-36-' || qa || '-1', 'practice-expiry-36-' || qa || '-2'];
  IF (SELECT count(*) FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources s JOIN public.journal_cloud_entitlements e
      ON e.user_id = s.owner_user_id AND e.last_verified_at = s.last_verified_at AND e.expires_at = s.authoritative_expires_at
      WHERE s.owner_user_id = qa AND s.external_customer_id = qa::text AND s.environment = 'PRODUCTION'
        AND s.provider = 'revenuecat' AND NOT s.authoritative_active AND s.last_event_id = events[2])
    OR (SELECT count(*) FROM public.journal_cloud_billing_events WHERE owner_user_id = qa) <> 2
    OR (SELECT count(*) FROM public.journal_cloud_billing_events WHERE owner_user_id = qa
      AND provider = 'revenuecat' AND environment = 'PRODUCTION' AND external_event_id = ANY(events)) <> 2 THEN
    RAISE EXCEPTION 'Practice billing changed since Step 36; review before cleanup';
  END IF;
  UPDATE public.journal_cloud_entitlements SET state = 'active', last_verified_at = timestamptz '2000-01-01 00:31:00+00',
    expires_at = clock_timestamp() - interval '1 second' WHERE user_id = qa;
  DELETE FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa AND last_event_id = events[2];
  DELETE FROM public.journal_cloud_billing_events WHERE owner_user_id = qa AND external_event_id = ANY(events);
  DELETE FROM public.journal_cloud_webhook_inbox WHERE provider = 'revenuecat' AND environment = 'PRODUCTION'
    AND external_event_id = ANY(events);
  UPDATE journal_cloud_private.upload_devices SET restore_challenge = NULL, restore_challenge_expires_at = NULL
    WHERE user_id = qa;
END;
$close$;
COMMIT;
SELECT EXISTS (SELECT 1 FROM public.journal_cloud_entitlements e JOIN auth.users a ON a.id = e.user_id
  WHERE a.email = 'journal-first-android-qa-31@example.org' AND e.last_verified_at = timestamptz '2000-01-01 00:31:00+00'
    AND e.expires_at <= clock_timestamp() AND journal_cloud_private.ordinary_expiry_recovery_deadline(e.user_id) IS NULL)
  AS pixel_expired_restore_window_closed;
