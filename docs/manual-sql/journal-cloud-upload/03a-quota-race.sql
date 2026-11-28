-- Open this file and 03b in two separate browser tabs in the siFia SQL Editor.
-- Run A, then immediately run B while A is running. Both scripts use the same
-- dedicated rehearsal account. After an interruption, inspect with 03d once both tabs stop.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $seed$
DECLARE
  qa uuid;
BEGIN
  SELECT id INTO STRICT qa FROM auth.users
    WHERE email = 'journal-recovery-qa-b343a0fd@example.org' FOR UPDATE;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.journal_cloud_entitlements'::regclass
             AND NOT tgisinternal AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'Entitlement table has an enabled custom trigger; run read-only 03d before cleanup';
  END IF;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa) THEN
    RAISE EXCEPTION 'QA account has a billing source; run read-only 03d before cleanup';
  END IF;
  IF EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa) THEN
    RAISE EXCEPTION 'QA account already has quota accounting; run read-only 03d before cleanup';
  END IF;
  -- Both database sessions must see this fixture. Only this QA identity receives
  -- a two-minute entitlement; last_verified_at marks the exact rehearsal row.
  INSERT INTO public.journal_cloud_entitlements AS existing
    (user_id,state,source_provider,source_environment,last_verified_at,expires_at)
    VALUES (qa,'active','revenuecat','PRODUCTION',timestamptz '2000-01-01 00:03:00+00',
            clock_timestamp() + interval '2 minutes')
    ON CONFLICT (user_id) DO UPDATE SET expires_at = EXCLUDED.expires_at
      WHERE existing.last_verified_at = EXCLUDED.last_verified_at
        AND existing.state = EXCLUDED.state
        AND existing.source_provider = EXCLUDED.source_provider
        AND existing.source_environment = EXCLUDED.source_environment
        AND existing.expires_at IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'QA entitlement differs from the quota rehearsal fixture; run read-only 03d';
  END IF;
END;
$seed$;
COMMIT;

BEGIN;
SET LOCAL statement_timeout = '35s';
SET LOCAL lock_timeout = '3s';
DO $first_request$
DECLARE
  qa uuid;
  byte_limit bigint;
  deadline timestamptz := clock_timestamp() + interval '27 seconds';
BEGIN
  SELECT u.id,e.storage_limit_bytes INTO STRICT qa,byte_limit
    FROM auth.users u JOIN public.journal_cloud_entitlements e ON e.user_id = u.id
    WHERE u.email = 'journal-recovery-qa-b343a0fd@example.org'
      AND e.last_verified_at = timestamptz '2000-01-01 00:03:00+00';
  PERFORM set_config('request.jwt.claim.sub',qa::text,true);
  PERFORM journal_cloud_private.reserve_snapshot('a328f387-a541-421c-a955-85f5473eb95a',byte_limit);
  PERFORM set_config('application_name','sifia-quota-race-A-ready',true);
  LOOP
    PERFORM pg_stat_clear_snapshot();
    EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity b
      WHERE b.datname = current_database() AND b.application_name = 'sifia-quota-race-B'
        AND pg_backend_pid() = ANY(pg_blocking_pids(b.pid)));
    IF clock_timestamp() >= deadline THEN
      RAISE EXCEPTION 'Two sessions did not overlap. Run 03c after both sessions finish.';
    END IF;
    PERFORM pg_sleep(0.1);
  END LOOP;
END;
$first_request$;
COMMIT;
SELECT true AS competing_reservation_observed;
