-- Run the entire file once as postgres after Step 68.
-- Prepares private server operations for the reminder sender. No cron, network
-- request, real recipient lookup or SMTP delivery runs during this migration.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

ALTER TABLE journal_cloud_private.recovery_email_reminders
  ADD COLUMN attempt_id uuid UNIQUE,
  ADD COLUMN delivery_state text NOT NULL DEFAULT 'pending',
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT recovery_email_attempt_state CHECK (
    (delivery_state = 'pending' AND attempt_id IS NULL) OR
    (delivery_state IN ('claimed', 'accepted', 'uncertain') AND attempt_id IS NOT NULL)
  );

-- Resolve the current confirmed address and deadline when a worker is ready to
-- send. A renewal, removal of the backup, or account change can invalidate a
-- queued reminder. Never persist the address in the queue.
CREATE VIEW journal_cloud_private.recovery_email_recipients WITH (security_invoker=true) AS
SELECT c.user_id, c.deadline, a.email::text AS email
FROM journal_cloud_private.recovery_email_candidates c JOIN auth.users a ON a.id = c.user_id;
REVOKE ALL ON journal_cloud_private.recovery_email_recipients FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.journal_cloud_claim_recovery_email()
RETURNS TABLE (attempt_id uuid, deadline timestamptz, email text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $claim$
  WITH candidate AS (
    SELECT q.user_id, q.deadline, r.email
    FROM journal_cloud_private.recovery_email_reminders q
    JOIN journal_cloud_private.recovery_email_recipients r USING (user_id, deadline)
    WHERE q.delivery_state = 'pending' AND q.next_attempt_at <= statement_timestamp()
      AND q.deadline > statement_timestamp()
    ORDER BY q.deadline, q.user_id
    LIMIT 1 FOR UPDATE OF q SKIP LOCKED
  )
  UPDATE journal_cloud_private.recovery_email_reminders q
  SET attempt_id = gen_random_uuid(), delivery_state = 'claimed'
  FROM candidate c
  WHERE q.user_id = c.user_id AND q.deadline = c.deadline AND q.delivery_state = 'pending'
  RETURNING q.attempt_id, q.deadline, c.email
$claim$;

-- A retry is allowed only if the mail transport definitively did not accept
-- the message. An ambiguous SMTP reply or a worker crash requires review.
CREATE FUNCTION public.journal_cloud_finish_recovery_email(p_attempt uuid, p_outcome text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $finish$
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('accepted', 'uncertain', 'retry') THEN
    RAISE EXCEPTION 'Invalid reminder outcome';
  END IF;
  UPDATE journal_cloud_private.recovery_email_reminders
    SET delivery_state = CASE WHEN p_outcome = 'retry' THEN 'pending' ELSE p_outcome END,
        attempt_id = CASE WHEN p_outcome = 'retry' THEN NULL ELSE p_attempt END,
        next_attempt_at = CASE WHEN p_outcome = 'retry' THEN statement_timestamp() + interval '1 hour'
                               ELSE next_attempt_at END
    WHERE attempt_id = p_attempt AND delivery_state = 'claimed';
  IF FOUND THEN RETURN true; END IF;
  RETURN EXISTS (SELECT FROM journal_cloud_private.recovery_email_reminders
                 WHERE attempt_id = p_attempt AND delivery_state = p_outcome);
END;
$finish$;

REVOKE ALL ON FUNCTION public.journal_cloud_claim_recovery_email(),
  public.journal_cloud_finish_recovery_email(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_claim_recovery_email(),
  public.journal_cloud_finish_recovery_email(uuid,text) TO service_role;

SAVEPOINT fixture;
-- This new view is still private to the migration transaction. Point it at one
-- synthetic account for the checks, then restore the real view by rollback.
CREATE OR REPLACE VIEW journal_cloud_private.recovery_email_recipients WITH (security_invoker=true) AS
SELECT current_setting('journal.test.user')::uuid AS user_id,
       current_setting('journal.test.due')::timestamptz AS deadline,
       'fixture@example.invalid'::text AS email;

DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  due timestamptz := statement_timestamp() + interval '2 days';
  claim record;
  fn regprocedure;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.journal_cloud_claim_recovery_email()'::regprocedure,
                            'public.journal_cloud_finish_recovery_email(uuid,text)'::regprocedure] LOOP
    IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
      OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected reminder sender permissions';
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass
             AND NOT tgisinternal AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'Review Auth triggers before the fixture';
  END IF;
  INSERT INTO auth.users(id) VALUES (account);
  INSERT INTO journal_cloud_private.recovery_email_reminders(user_id, deadline) VALUES (account, due);
  PERFORM set_config('journal.test.user', account::text, true);
  PERFORM set_config('journal.test.due', (due + interval '1 day')::text, true);
  IF EXISTS (SELECT FROM public.journal_cloud_claim_recovery_email()) THEN
    RAISE EXCEPTION 'A superseded deadline was claimed';
  END IF;
  PERFORM set_config('journal.test.due', due::text, true);
  SELECT * INTO STRICT claim FROM public.journal_cloud_claim_recovery_email();
  IF claim.email IS DISTINCT FROM 'fixture@example.invalid' OR claim.deadline IS DISTINCT FROM due
    OR claim.attempt_id IS NULL THEN RAISE EXCEPTION 'Unexpected reminder recipient'; END IF;
  IF EXISTS (SELECT FROM public.journal_cloud_claim_recovery_email()) THEN
    RAISE EXCEPTION 'An outstanding attempt was claimed again';
  END IF;
  IF NOT public.journal_cloud_finish_recovery_email(claim.attempt_id, 'retry') THEN
    RAISE EXCEPTION 'Definite pre-delivery failure was not deferred';
  END IF;
  IF EXISTS (SELECT FROM public.journal_cloud_claim_recovery_email()) THEN RAISE EXCEPTION 'Retry too early'; END IF;
  UPDATE journal_cloud_private.recovery_email_reminders SET next_attempt_at = now() WHERE user_id = account;
  SELECT * INTO STRICT claim FROM public.journal_cloud_claim_recovery_email();
  IF NOT public.journal_cloud_finish_recovery_email(claim.attempt_id, 'accepted') THEN RAISE EXCEPTION 'Completion failed'; END IF;
  IF NOT public.journal_cloud_finish_recovery_email(claim.attempt_id, 'accepted') THEN RAISE EXCEPTION 'Repeated completion failed'; END IF;
  IF public.journal_cloud_finish_recovery_email(claim.attempt_id, 'retry')
    OR EXISTS (SELECT FROM public.journal_cloud_claim_recovery_email()) THEN RAISE EXCEPTION 'Accepted reminder reopened'; END IF;
  due := due + interval '1 day';
  INSERT INTO journal_cloud_private.recovery_email_reminders(user_id, deadline) VALUES (account, due);
  PERFORM set_config('journal.test.due', due::text, true);
  SELECT * INTO STRICT claim FROM public.journal_cloud_claim_recovery_email();
  IF NOT public.journal_cloud_finish_recovery_email(claim.attempt_id, 'uncertain') THEN RAISE EXCEPTION 'Unknown outcome lost'; END IF;
  IF EXISTS (SELECT FROM public.journal_cloud_claim_recovery_email()) THEN RAISE EXCEPTION 'Uncertain delivery retried'; END IF;
END;
$checks$;
ROLLBACK TO SAVEPOINT fixture;
RELEASE SAVEPOINT fixture;
NOTIFY pgrst, 'reload schema';
COMMIT;
SELECT to_regprocedure('public.journal_cloud_claim_recovery_email()') IS NOT NULL AND
       to_regprocedure('public.journal_cloud_finish_recovery_email(uuid,text)') IS NOT NULL AS recovery_email_claim_ready;
