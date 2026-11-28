-- Run in the second siFia SQL Editor browser tab while 03a is running.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL statement_timeout = '35s';
SET LOCAL lock_timeout = '12s';
SET LOCAL application_name = 'sifia-quota-race-B';
DO $competing_request$
DECLARE
  qa uuid;
  byte_limit bigint;
  deadline timestamptz := clock_timestamp() + interval '12 seconds';
BEGIN
  LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
      AND application_name = 'sifia-quota-race-A-ready');
    IF clock_timestamp() >= deadline THEN
      RAISE EXCEPTION 'First session did not become ready. Run 03c after both sessions finish.';
    END IF;
    PERFORM pg_sleep(0.1);
  END LOOP;
  SELECT u.id,e.storage_limit_bytes INTO STRICT qa,byte_limit FROM auth.users u
    JOIN public.journal_cloud_entitlements e ON e.user_id = u.id
    WHERE u.email = 'journal-recovery-qa-b343a0fd@example.org'
      AND e.last_verified_at = timestamptz '2000-01-01 00:03:00+00';
  PERFORM set_config('request.jwt.claim.sub',qa::text,true);
  BEGIN
    PERFORM journal_cloud_private.reserve_snapshot('63d370dc-47dc-4d07-ac30-ab254a22c897',1);
    RAISE EXCEPTION 'Competing reservation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'Journal Cloud storage limit reached' THEN RAISE; END IF;
  END;
  -- A repeat of the winning request must succeed even with zero bytes free.
  PERFORM journal_cloud_private.reserve_snapshot('a328f387-a541-421c-a955-85f5473eb95a',byte_limit);
  IF (SELECT allocated_bytes FROM journal_cloud_private.quota_accounts WHERE user_id = qa) IS DISTINCT FROM byte_limit
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa) <> 1
    OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa
      AND snapshot_id = 'a328f387-a541-421c-a955-85f5473eb95a' AND ciphertext_bytes = byte_limit) THEN
    RAISE EXCEPTION 'Unexpected final quota or reservations';
  END IF;
  DELETE FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa
    AND snapshot_id = 'a328f387-a541-421c-a955-85f5473eb95a';
  DELETE FROM journal_cloud_private.quota_accounts WHERE user_id = qa;
  DELETE FROM public.journal_cloud_entitlements WHERE user_id = qa
    AND last_verified_at = timestamptz '2000-01-01 00:03:00+00';
  IF NOT FOUND OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.snapshot_reservations WHERE user_id = qa) THEN
    RAISE EXCEPTION 'Rehearsal cleanup failed';
  END IF;
END;
$competing_request$;
COMMIT;
SELECT true AS quota_race_passed, true AS rehearsal_rows_removed;
