-- Run the whole file manually as postgres. One sandbox billing check at the
-- next minute. The shared HTTP queue receives only a public dispatch ID.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
SELECT pg_advisory_xact_lock(hashtextextended('journal-cloud-sandbox-recovery-once', 0));
CREATE TABLE IF NOT EXISTS journal_cloud_private.sandbox_billing_schedule_check (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  request_id bigint,
  queued_at timestamptz
);
ALTER TABLE journal_cloud_private.sandbox_billing_schedule_check
  ADD COLUMN IF NOT EXISTS dispatch_id uuid,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS finished_at timestamptz,
  ADD COLUMN IF NOT EXISTS result_status integer,
  ADD COLUMN IF NOT EXISTS matched integer,
  ADD COLUMN IF NOT EXISTS reconciled integer,
  ADD COLUMN IF NOT EXISTS failed integer;
REVOKE ALL ON journal_cloud_private.sandbox_billing_schedule_check FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE journal_cloud_private.sandbox_billing_schedule_check ENABLE ROW LEVEL SECURITY;
INSERT INTO journal_cloud_private.sandbox_billing_schedule_check (singleton)
VALUES (true) ON CONFLICT (singleton) DO NOTHING;

CREATE OR REPLACE FUNCTION public.journal_cloud_claim_sandbox_billing_run(p_dispatch_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $claim$
BEGIN
  UPDATE journal_cloud_private.sandbox_billing_schedule_check
  SET claimed_at = clock_timestamp()
  WHERE singleton AND dispatch_id = p_dispatch_id AND request_id IS NOT NULL
    AND queued_at > clock_timestamp() - interval '5 minutes'
    AND claimed_at IS NULL AND finished_at IS NULL;
  RETURN FOUND;
END;
$claim$;

CREATE OR REPLACE FUNCTION public.journal_cloud_finish_sandbox_billing_run(
  p_dispatch_id uuid, p_http_status integer, p_matched integer, p_reconciled integer, p_failed integer
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $finish$
BEGIN
  IF p_http_status = 200 AND (p_failed IS DISTINCT FROM 0 OR p_matched IS NULL
    OR p_reconciled IS NULL OR p_matched < 0 OR p_reconciled < 0 OR p_matched + p_reconciled <> 2)
  THEN RAISE EXCEPTION 'Invalid sandbox billing result'; END IF;
  UPDATE journal_cloud_private.sandbox_billing_schedule_check
  SET finished_at = clock_timestamp(), result_status = p_http_status,
      matched = p_matched, reconciled = p_reconciled, failed = p_failed
  WHERE singleton AND dispatch_id = p_dispatch_id AND claimed_at IS NOT NULL AND finished_at IS NULL;
  RETURN FOUND;
END;
$finish$;
REVOKE ALL ON FUNCTION public.journal_cloud_claim_sandbox_billing_run(uuid),
  public.journal_cloud_finish_sandbox_billing_run(uuid,integer,integer,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_claim_sandbox_billing_run(uuid),
  public.journal_cloud_finish_sandbox_billing_run(uuid,integer,integer,integer,integer) TO service_role;

SAVEPOINT claim_checks;
DO $verify$
DECLARE
  test_id uuid := gen_random_uuid();
BEGIN
  IF EXISTS (SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role')) r(role_name)
    CROSS JOIN (VALUES ('public.journal_cloud_claim_sandbox_billing_run(uuid)'::regprocedure),
      ('public.journal_cloud_finish_sandbox_billing_run(uuid,integer,integer,integer,integer)'::regprocedure)) f(signature)
    WHERE has_function_privilege(r.role_name,f.signature,'EXECUTE') <> (r.role_name = 'service_role'))
  THEN RAISE EXCEPTION 'Review sandbox scheduler permissions'; END IF;
  UPDATE journal_cloud_private.sandbox_billing_schedule_check SET dispatch_id = test_id, request_id = 1,
    queued_at = clock_timestamp() - interval '10 minutes', claimed_at = NULL, finished_at = NULL WHERE singleton;
  IF public.journal_cloud_claim_sandbox_billing_run(test_id) THEN RAISE EXCEPTION 'Expired dispatch accepted'; END IF;
  UPDATE journal_cloud_private.sandbox_billing_schedule_check SET queued_at = clock_timestamp() WHERE singleton;
  IF NOT public.journal_cloud_claim_sandbox_billing_run(test_id) THEN RAISE EXCEPTION 'Fresh dispatch rejected'; END IF;
  IF public.journal_cloud_claim_sandbox_billing_run(test_id) THEN RAISE EXCEPTION 'Duplicate dispatch accepted'; END IF;
  IF NOT public.journal_cloud_finish_sandbox_billing_run(test_id,200,2,0,0) THEN RAISE EXCEPTION 'Completion failed'; END IF;
  IF public.journal_cloud_finish_sandbox_billing_run(test_id,200,2,0,0) THEN RAISE EXCEPTION 'Duplicate completion accepted'; END IF;
END;
$verify$;
ROLLBACK TO SAVEPOINT claim_checks;
RELEASE SAVEPOINT claim_checks;

DO $setup$
DECLARE
  job_name constant text := 'journal-cloud-sandbox-recovery-once';
  job_command constant text := $command$
    DO $run$
    DECLARE
      dispatch uuid := gen_random_uuid();
      network_id bigint;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('journal-cloud-sandbox-recovery-once', 0));
      PERFORM cron.unschedule('journal-cloud-sandbox-recovery-once');
      BEGIN
        SELECT net.http_post(
          url := 'https://aesmrjinczhknchlrsmt.supabase.co/functions/v1/journal-cloud-scheduled-sandbox-recovery',
          headers := jsonb_build_object('Content-Type','application/json','X-Journal-Dispatch-Id',dispatch::text),
          body := '{}'::jsonb, timeout_milliseconds := 60000
        ) INTO STRICT network_id;
        UPDATE journal_cloud_private.sandbox_billing_schedule_check SET
          dispatch_id = dispatch, request_id = network_id, queued_at = clock_timestamp(),
          claimed_at = NULL, finished_at = NULL, result_status = NULL, matched = NULL, reconciled = NULL, failed = NULL
        WHERE singleton;
      EXCEPTION WHEN OTHERS THEN
        UPDATE journal_cloud_private.sandbox_billing_schedule_check SET
          dispatch_id = dispatch, request_id = NULL, queued_at = clock_timestamp(), claimed_at = NULL,
          finished_at = clock_timestamp(), result_status = 503, matched = NULL, reconciled = NULL, failed = NULL
        WHERE singleton;
        RAISE WARNING 'Sandbox billing dispatch failed (%)', SQLSTATE;
      END;
    END;
    $run$;
  $command$;
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = job_name AND username = current_user AND command <> job_command)
  THEN RAISE EXCEPTION 'A different sandbox job already has this name. Review before scheduling'; END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = job_name AND username = current_user)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.sandbox_billing_schedule_check q WHERE singleton AND dispatch_id IS NOT NULL
      AND (result_status = 200 OR (finished_at IS NULL AND queued_at > clock_timestamp() - interval '7 minutes'
        AND (claimed_at IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM net._http_response r WHERE r.id = q.request_id AND r.status_code = 503
        )))))
  THEN RETURN; END IF;
  PERFORM cron.schedule(job_name, '* * * * *', job_command);
END;
$setup$;
COMMIT;

SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'journal-cloud-sandbox-recovery-once' AND username = current_user)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.sandbox_billing_schedule_check WHERE dispatch_id IS NOT NULL)
    AS sandbox_billing_check_scheduled;
