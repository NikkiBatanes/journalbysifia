-- Final testing only. Running this file requests one email to the operator's configured QA inbox.
-- Configure the QA inbox and SMTP secrets and deploy the worker first. Apply Step 74 and keep its job paused.
-- Run again to see the recorded HTTP status. A normal rerun never sends another message.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $qa$
DECLARE
  -- Set true only for an intentional repeat after checking the response and the inbox (including spam).
  request_another boolean := false;
  previous_id bigint;
  dispatch uuid;
  submitted_id bigint;
BEGIN
  IF NOT EXISTS (SELECT FROM cron.job WHERE jobname='journal-cloud-recovery-reminders'
                 AND username=current_user AND NOT active)
     OR EXISTS (SELECT FROM cron.job WHERE jobname='journal-cloud-recovery-reminders' AND active) THEN
    RAISE EXCEPTION 'Use the paused reminder schedule for the hosted inbox check';
  END IF;

  SELECT qa_request_id INTO STRICT previous_id
    FROM journal_cloud_private.reminder_dispatch WHERE singleton FOR UPDATE;
  IF previous_id IS NOT NULL THEN
    IF NOT request_another THEN RETURN; END IF;
    IF EXISTS (SELECT FROM net.http_request_queue WHERE id=previous_id)
       OR EXISTS (SELECT FROM journal_cloud_private.reminder_dispatch
                  WHERE singleton AND issued_at > clock_timestamp()-interval '5 minutes') THEN
      RAISE EXCEPTION 'The previous request is still recent or queued';
    END IF;
  END IF;

  dispatch := gen_random_uuid();
  SELECT net.http_post(
    url:='https://aesmrjinczhknchlrsmt.supabase.co/functions/v1/journal-cloud-recovery-reminders',
    headers:=jsonb_build_object('Content-Type','application/json','X-Journal-Dispatch-Id',dispatch::text),
    body:='{}'::jsonb,timeout_milliseconds:=90000) INTO STRICT submitted_id;
  IF submitted_id IS NULL THEN RAISE EXCEPTION 'Could not submit the QA request'; END IF;
  UPDATE journal_cloud_private.reminder_dispatch
    SET token=dispatch,issued_at=clock_timestamp(),purpose='qa',qa_request_id=submitted_id WHERE singleton;
END;
$qa$;
COMMIT;

SELECT d.qa_request_id IS NOT NULL AS qa_request_submitted,
       r.status_code AS worker_http_status, r.timed_out AS request_timed_out
FROM journal_cloud_private.reminder_dispatch d
LEFT JOIN net._http_response r ON r.id=d.qa_request_id
WHERE d.singleton;
