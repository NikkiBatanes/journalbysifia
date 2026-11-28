-- Only for an interrupted/failed race. Wait until both requests finish first.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $cleanup$
DECLARE
  qa uuid;
  e public.journal_cloud_entitlements%ROWTYPE;
BEGIN
  SELECT id INTO STRICT qa FROM auth.users WHERE email = 'journal-recovery-qa-b343a0fd@example.org' FOR UPDATE;
  SELECT * INTO e FROM public.journal_cloud_entitlements WHERE user_id = qa FOR UPDATE;
  IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa) THEN
    RETURN;
  END IF;
  IF e.last_verified_at IS DISTINCT FROM timestamptz '2000-01-01 00:03:00+00'
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa) THEN
    RAISE EXCEPTION 'Unexpected billing data for the rehearsal identity; cleanup cancelled';
  END IF;
  PERFORM 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa FOR UPDATE;
  IF EXISTS (SELECT 1 FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa
      AND snapshot_id NOT IN ('a328f387-a541-421c-a955-85f5473eb95a','63d370dc-47dc-4d07-ac30-ab254a22c897')) THEN
    RAISE EXCEPTION 'Unexpected snapshot for the rehearsal identity; cleanup cancelled';
  END IF;
  DELETE FROM journal_cloud_private.quota_accounts WHERE user_id = qa;
  DELETE FROM public.journal_cloud_entitlements WHERE user_id = qa AND last_verified_at = e.last_verified_at;
END;
$cleanup$;
COMMIT;
SELECT true AS quota_race_cleanup_complete;
