-- Run manually as postgres in the siFia Supabase SQL Editor after Step 48.
-- Starts a daily read-only billing comparison. Only the scheduler bookkeeping
-- is writable. HTTP requests carry a disposable dispatch ID and no credentials.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE TABLE journal_cloud_private.production_billing_check (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  after_owner uuid, dispatch_id uuid, claimed boolean NOT NULL DEFAULT false,
  due_at timestamptz NOT NULL DEFAULT now(), last_attempt_at timestamptz,
  failures_since_page bigint NOT NULL DEFAULT 0,
  matched bigint NOT NULL DEFAULT 0, mismatched bigint NOT NULL DEFAULT 0,
  last_completed_at timestamptz, last_matched bigint, last_mismatched bigint
);
REVOKE ALL ON journal_cloud_private.production_billing_check FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE journal_cloud_private.production_billing_check ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.production_billing_check FORCE ROW LEVEL SECURITY;
INSERT INTO journal_cloud_private.production_billing_check DEFAULT VALUES;

CREATE FUNCTION public.journal_cloud_claim_production_billing_check(p_dispatch uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE journal_cloud_private.production_billing_check
     SET claimed = true
   WHERE singleton AND dispatch_id = p_dispatch AND NOT claimed
     AND last_attempt_at > clock_timestamp() - interval '5 minutes'
  RETURNING jsonb_build_object('after', after_owner)
$$;

CREATE FUNCTION public.journal_cloud_finish_production_billing_check(
  p_dispatch uuid, p_ok boolean, p_matched integer, p_mismatched integer, p_after uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_ok IS NULL OR p_matched IS NULL OR p_mismatched IS NULL OR p_matched < 0 OR p_mismatched < 0
     OR p_matched::bigint + p_mismatched > 25
     OR (p_after IS NOT NULL AND (NOT p_ok OR p_matched + p_mismatched <> 25)) THEN
    RAISE EXCEPTION 'Invalid billing comparison result';
  END IF;
  UPDATE journal_cloud_private.production_billing_check SET
    dispatch_id = NULL, claimed = false,
    due_at = CASE WHEN NOT p_ok THEN now() + interval '10 minutes'
       WHEN p_after IS NULL THEN now() + interval '1 day' ELSE now() END,
    failures_since_page = CASE WHEN p_ok THEN 0 ELSE failures_since_page + 1 END,
    after_owner = CASE WHEN p_ok THEN p_after ELSE after_owner END,
    last_completed_at = CASE WHEN p_ok AND p_after IS NULL THEN now() ELSE last_completed_at END,
    last_matched = CASE WHEN p_ok AND p_after IS NULL THEN matched + p_matched ELSE last_matched END,
    last_mismatched = CASE WHEN p_ok AND p_after IS NULL THEN mismatched + p_mismatched ELSE last_mismatched END,
    matched = CASE WHEN NOT p_ok THEN matched WHEN p_after IS NULL THEN 0 ELSE matched + p_matched END,
    mismatched = CASE WHEN NOT p_ok THEN mismatched WHEN p_after IS NULL THEN 0 ELSE mismatched + p_mismatched END
  WHERE singleton AND dispatch_id = p_dispatch AND claimed
    AND (p_after IS NULL OR after_owner IS NULL OR p_after > after_owner);
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.journal_cloud_claim_production_billing_check(uuid),
  public.journal_cloud_finish_production_billing_check(uuid,boolean,integer,integer,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_claim_production_billing_check(uuid),
  public.journal_cloud_finish_production_billing_check(uuid,boolean,integer,integer,uuid) TO service_role;

-- Exercise scheduler bookkeeping without querying any subscriber or contacting a store.
SAVEPOINT synthetic_check;
DO $$
DECLARE d uuid := gen_random_uuid(); c uuid := gen_random_uuid(); q journal_cloud_private.production_billing_check;
BEGIN
  IF EXISTS (SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role')) r(n)
    CROSS JOIN (VALUES ('public.journal_cloud_claim_production_billing_check(uuid)'::regprocedure),
    ('public.journal_cloud_finish_production_billing_check(uuid,boolean,integer,integer,uuid)'::regprocedure)) f(sig)
    WHERE has_function_privilege(r.n, f.sig, 'EXECUTE') <> (r.n = 'service_role'))
    THEN RAISE EXCEPTION 'Unexpected scheduler permissions'; END IF;
  UPDATE journal_cloud_private.production_billing_check SET dispatch_id = d, last_attempt_at = now() - interval '1 hour';
  IF public.journal_cloud_claim_production_billing_check(d) IS NOT NULL THEN RAISE EXCEPTION 'Expired dispatch accepted'; END IF;
  UPDATE journal_cloud_private.production_billing_check SET last_attempt_at = now();
  IF public.journal_cloud_claim_production_billing_check(d) IS DISTINCT FROM '{"after":null}'::jsonb
    THEN RAISE EXCEPTION 'First page claim failed'; END IF;
  IF public.journal_cloud_claim_production_billing_check(d) IS NOT NULL THEN RAISE EXCEPTION 'Duplicate claim accepted'; END IF;
  IF NOT public.journal_cloud_finish_production_billing_check(d,true,24,1,c) THEN RAISE EXCEPTION 'Page completion failed'; END IF;
  IF public.journal_cloud_finish_production_billing_check(d,true,24,1,c) THEN RAISE EXCEPTION 'Duplicate completion accepted'; END IF;
  FOR i IN 1..2 LOOP
    d := gen_random_uuid();
    UPDATE journal_cloud_private.production_billing_check SET dispatch_id = d, last_attempt_at = now();
    IF public.journal_cloud_claim_production_billing_check(d) IS DISTINCT FROM jsonb_build_object('after', c)
      THEN RAISE EXCEPTION 'Lost page cursor'; END IF;
    IF NOT public.journal_cloud_finish_production_billing_check(d,i=2,2,0,NULL) THEN RAISE EXCEPTION 'Retry failed'; END IF;
  END LOOP;
  SELECT * INTO STRICT q FROM journal_cloud_private.production_billing_check;
  IF q.last_matched IS DISTINCT FROM 26 OR q.last_mismatched IS DISTINCT FROM 1 OR q.after_owner IS NOT NULL
    OR q.last_completed_at IS NULL OR q.failures_since_page <> 0 THEN RAISE EXCEPTION 'Invalid scan totals'; END IF;
END;
$$;
ROLLBACK TO SAVEPOINT synthetic_check;
RELEASE SAVEPOINT synthetic_check;

DO $setup$
DECLARE job_name constant text := 'journal-cloud-production-billing-comparison';
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = job_name) THEN RAISE EXCEPTION 'Job name already in use'; END IF;
  PERFORM cron.schedule(job_name,'*/2 * * * *',$job$
    DO $tick$
    DECLARE d uuid; request_id bigint;
    BEGIN
      -- Claim a due page under its row lock before submitting the HTTP request.
      -- A lost response is retried after the lease. Late completions cannot advance a new dispatch.
      UPDATE journal_cloud_private.production_billing_check SET
        failures_since_page = failures_since_page + CASE WHEN dispatch_id IS NULL THEN 0 ELSE 1 END,
        dispatch_id = gen_random_uuid(), claimed = false, last_attempt_at = now(), due_at = now() + interval '10 minutes'
      WHERE singleton AND due_at <= now() RETURNING dispatch_id INTO d;
      IF FOUND THEN
        SELECT net.http_post(
          url := 'https://aesmrjinczhknchlrsmt.supabase.co/functions/v1/journal-cloud-scheduled-production-check',
          headers := jsonb_build_object('Content-Type','application/json','X-Journal-Dispatch-Id',d::text),
          body := '{}'::jsonb, timeout_milliseconds := 90000
        ) INTO STRICT request_id;
        IF request_id IS NULL THEN RAISE EXCEPTION 'Unable to enqueue production comparison'; END IF;
      END IF;
    END;
    $tick$;
  $job$);
END;
$setup$;
COMMIT;

SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'journal-cloud-production-billing-comparison'
  AND active AND username = current_user) AS production_billing_comparison_scheduled;
