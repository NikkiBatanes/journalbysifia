-- Manual rollout after Steps 69 and 73. The job is created paused in the same transaction.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';
-- Earlier reminders were all final-week messages. Preserve their delivery state and attempt IDs.
ALTER TABLE journal_cloud_private.recovery_email_reminders
  ADD COLUMN notice_kind text NOT NULL DEFAULT 'final_week'
    CHECK (notice_kind IN ('service_ended', 'final_week')),
  DROP CONSTRAINT recovery_email_reminders_pkey,
  ADD PRIMARY KEY (user_id, deadline, notice_kind);

CREATE VIEW journal_cloud_private.recovery_email_notices WITH (security_invoker=true) AS
WITH live_accounts AS (
  SELECT e.user_id, journal_cloud_private.subscriber_backup_access(e.user_id) AS access_state,
    journal_cloud_private.ordinary_expiry_recovery_deadline(e.user_id) AS deadline,
    (a.email_confirmed_at IS NOT NULL AND NULLIF(btrim(a.email), '') IS NOT NULL
      AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until <= statement_timestamp())
    ) AS contactable,
    EXISTS (
      SELECT FROM journal_cloud_private.snapshot_uploads u
      JOIN journal_cloud_private.verified_snapshot_objects v USING (user_id, snapshot_id)
      JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
      JOIN storage.objects o ON o.id = v.object_id AND o.bucket_id = 'journal-cloud-backups'
        AND o.name = u.user_id::text || '/' || u.snapshot_id::text || '.bin'
        AND o.metadata->>'size' = r.ciphertext_bytes::text
      JOIN storage.buckets b ON b.id = o.bucket_id AND b.public IS FALSE
      JOIN journal_cloud_private.vaults vault ON vault.user_id = u.user_id
      WHERE u.user_id = e.user_id AND r.ciphertext_bytes BETWEEN 1 AND 12582912
    ) AS has_backup
  FROM public.journal_cloud_entitlements e
  JOIN auth.users a ON a.id = e.user_id
  WHERE e.state = 'inactive' AND e.source_provider = 'revenuecat'
    AND e.source_environment = 'PRODUCTION'
)
SELECT user_id, deadline,
  CASE WHEN deadline <= statement_timestamp() + interval '168 hours' THEN 'final_week'
       ELSE 'service_ended' END AS notice_kind
FROM live_accounts
WHERE access_state = 'recovery_only' AND contactable AND has_backup
  AND deadline > statement_timestamp()
  AND (deadline <= statement_timestamp() + interval '168 hours'
    OR deadline > statement_timestamp() + interval '1992 hours'); -- first 7 of the 90 recovery days
REVOKE ALL ON journal_cloud_private.recovery_email_notices FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the earlier final-week audience and recipient views for their existing callers.
CREATE OR REPLACE VIEW journal_cloud_private.recovery_email_candidates WITH (security_invoker=true) AS
SELECT user_id, deadline FROM journal_cloud_private.recovery_email_notices WHERE notice_kind='final_week';

CREATE OR REPLACE FUNCTION journal_cloud_private.queue_recovery_email_reminders()
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE added integer;
BEGIN
  INSERT INTO journal_cloud_private.recovery_email_reminders (user_id, deadline, notice_kind)
    SELECT n.user_id, n.deadline, n.notice_kind FROM journal_cloud_private.recovery_email_notices n
    WHERE NOT EXISTS (
      SELECT FROM journal_cloud_private.recovery_email_reminders q
      WHERE (q.user_id,q.deadline,q.notice_kind)=(n.user_id,n.deadline,n.notice_kind)
    )
    ORDER BY n.deadline, n.user_id LIMIT 100
    ON CONFLICT (user_id,deadline,notice_kind) DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END;
$$;

CREATE FUNCTION public.journal_cloud_claim_recovery_email_notice(p_include_service_ended boolean)
RETURNS TABLE (attempt_id uuid, deadline timestamptz, email text, notice_kind text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH candidate AS (
    SELECT q.user_id, q.deadline, q.notice_kind, a.email::text AS email
    FROM journal_cloud_private.recovery_email_reminders q
    JOIN journal_cloud_private.recovery_email_notices n USING (user_id,deadline,notice_kind)
    JOIN auth.users a ON a.id=q.user_id
    WHERE q.delivery_state='pending' AND q.next_attempt_at<=statement_timestamp()
      AND (p_include_service_ended OR q.notice_kind='final_week')
    ORDER BY q.deadline,q.user_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED
  )
  UPDATE journal_cloud_private.recovery_email_reminders q
    SET attempt_id=gen_random_uuid(), delivery_state='claimed'
    FROM candidate c WHERE (q.user_id,q.deadline,q.notice_kind)=(c.user_id,c.deadline,c.notice_kind)
      AND q.delivery_state='pending'
    RETURNING q.attempt_id,q.deadline,c.email,q.notice_kind
$$;
REVOKE ALL ON FUNCTION public.journal_cloud_claim_recovery_email_notice(boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_claim_recovery_email_notice(boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.journal_cloud_claim_recovery_email()
RETURNS TABLE (attempt_id uuid, deadline timestamptz, email text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.attempt_id,c.deadline,c.email FROM public.journal_cloud_claim_recovery_email_notice(false) c
$$;

CREATE TABLE journal_cloud_private.reminder_dispatch (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  token uuid, issued_at timestamptz,
  purpose text NOT NULL DEFAULT 'subscriber' CHECK (purpose IN ('subscriber','qa')),
  qa_request_id bigint
);
REVOKE ALL ON journal_cloud_private.reminder_dispatch FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE journal_cloud_private.reminder_dispatch ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.reminder_dispatch FORCE ROW LEVEL SECURITY;
INSERT INTO journal_cloud_private.reminder_dispatch DEFAULT VALUES;

CREATE FUNCTION public.journal_cloud_claim_reminder_dispatch(p_dispatch uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE claimed_purpose text;
BEGIN
  UPDATE journal_cloud_private.reminder_dispatch SET token=NULL
    WHERE singleton AND token=p_dispatch AND issued_at>clock_timestamp()-interval '4 minutes'
    RETURNING purpose INTO claimed_purpose;
  RETURN claimed_purpose;
END;
$$;
REVOKE ALL ON FUNCTION public.journal_cloud_claim_reminder_dispatch(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_claim_reminder_dispatch(uuid) TO service_role;

DO $setup$
DECLARE job bigint;
BEGIN
  IF EXISTS (SELECT FROM cron.job WHERE jobname='journal-cloud-recovery-reminders') THEN
    RAISE EXCEPTION 'Reminder job already exists. Review its state.'; END IF;
  SELECT cron.schedule('journal-cloud-recovery-reminders','*/5 * * * *',$job$
    DO $tick$
    DECLARE dispatch uuid; request_id bigint;
    BEGIN
      PERFORM journal_cloud_private.queue_recovery_email_reminders();
      IF EXISTS (SELECT FROM journal_cloud_private.recovery_email_reminders q
        JOIN journal_cloud_private.recovery_email_notices n USING (user_id,deadline,notice_kind)
        WHERE q.delivery_state='pending' AND q.next_attempt_at<=now()) THEN
        UPDATE journal_cloud_private.reminder_dispatch SET token=gen_random_uuid(),issued_at=now(),purpose='subscriber'
          WHERE singleton RETURNING token INTO STRICT dispatch;
        SELECT net.http_post(
          url:='https://aesmrjinczhknchlrsmt.supabase.co/functions/v1/journal-cloud-recovery-reminders',
          headers:=jsonb_build_object('Content-Type','application/json','X-Journal-Dispatch-Id',dispatch::text),
          body:='{}'::jsonb,timeout_milliseconds:=90000) INTO STRICT request_id;
        IF request_id IS NULL THEN RAISE EXCEPTION 'Reminder dispatch unavailable'; END IF;
      END IF;
    END;
    $tick$;
  $job$) INTO STRICT job;
  PERFORM cron.alter_job(job,active:=false);
END;
$setup$;
COMMIT;
SELECT EXISTS (SELECT FROM cron.job WHERE jobname='journal-cloud-recovery-reminders' AND NOT active AND username=current_user)
  AS reminder_schedule_prepared_and_paused;
