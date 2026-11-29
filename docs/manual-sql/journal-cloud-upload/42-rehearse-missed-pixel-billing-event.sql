-- Run once manually as postgres. This creates one labelled, deliberately stale
-- SANDBOX billing observation for the Pixel tester. The next independent provider
-- check repairs it. The QA production fixture must already be closed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
DO $rehearse$
DECLARE
  tester uuid;
  source_active boolean;
  fixture_id constant text := 'sandbox-recovery-drill-42-pixel';
  result jsonb;
BEGIN
  SELECT u.id INTO STRICT tester
    FROM auth.users u JOIN public.journal_cloud_sandbox_recovery_accounts() a ON a.owner_id = u.id
    WHERE u.email = 'journal-first-android-qa-31@example.org';
  SELECT s.authoritative_active INTO STRICT source_active
    FROM public.journal_cloud_entitlement_sources s WHERE s.owner_user_id = tester
    AND s.environment = 'SANDBOX' AND s.provider = 'revenuecat'
    AND s.entitlement_lookup_key = 'journal_cloud' FOR UPDATE;

  IF EXISTS (SELECT 1 FROM public.journal_cloud_webhook_inbox WHERE environment = 'SANDBOX'
    AND provider = 'revenuecat' AND external_event_id = fixture_id) THEN
    RAISE NOTICE 'This rehearsal was already started';
    RETURN;
  END IF;
  result := public.reconcile_journal_cloud_entitlement(
    fixture_id, encode(extensions.digest(fixture_id, 'sha256'), 'hex'),
    'SANDBOX_RECOVERY_FIXTURE', 'reconcile', 'missed_event_rehearsal', 'SANDBOX',
    tester, tester::text, NULL, NULL, NOT source_active,
    CASE WHEN source_active THEN NULL::timestamptz ELSE statement_timestamp() + interval '1 hour' END,
    clock_timestamp());
  IF result->>'status' IS DISTINCT FROM 'reconciled' OR NOT EXISTS (
    SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = tester
    AND environment = 'SANDBOX' AND provider = 'revenuecat' AND last_event_id = fixture_id
    AND authoritative_active IS DISTINCT FROM source_active
  ) THEN RAISE EXCEPTION 'Sandbox rehearsal not staged'; END IF;
END;
$rehearse$;
COMMIT;
SELECT EXISTS (
  SELECT 1 FROM public.journal_cloud_billing_events WHERE environment = 'SANDBOX'
    AND provider = 'revenuecat' AND external_event_id = 'sandbox-recovery-drill-42-pixel'
    AND event_type = 'SANDBOX_RECOVERY_FIXTURE' AND disposition = 'reconcile'
) AS sandbox_recovery_drill_staged_once;
