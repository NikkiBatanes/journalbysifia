-- Run this full file once in the siFia Supabase SQL Editor as postgres after Step 67.
-- Installs private queue storage. The only enqueue calls here use a rolled-back
-- fixture. No schedule or email delivery is enabled.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE TABLE journal_cloud_private.recovery_email_reminders (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  deadline timestamptz NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (user_id, deadline)
);
ALTER TABLE journal_cloud_private.recovery_email_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.recovery_email_reminders FORCE ROW LEVEL SECURITY;

CREATE VIEW journal_cloud_private.recovery_email_candidates WITH (security_invoker=true) AS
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
      WHERE u.user_id = e.user_id AND r.ciphertext_bytes BETWEEN 1 AND 2097152
    ) AS has_backup
  FROM public.journal_cloud_entitlements e
  JOIN auth.users a ON a.id = e.user_id
  WHERE e.state = 'inactive' AND e.source_provider = 'revenuecat'
    AND e.source_environment = 'PRODUCTION'
)
SELECT user_id, deadline FROM live_accounts
WHERE access_state = 'recovery_only' AND contactable AND has_backup
  AND deadline > statement_timestamp()
  AND deadline <= statement_timestamp() + interval '168 hours';

REVOKE ALL ON journal_cloud_private.recovery_email_reminders,
  journal_cloud_private.recovery_email_candidates FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION journal_cloud_private.queue_recovery_email_reminders()
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $queue$
DECLARE
  added integer;
BEGIN
  INSERT INTO journal_cloud_private.recovery_email_reminders (user_id, deadline)
  SELECT c.user_id, c.deadline FROM journal_cloud_private.recovery_email_candidates c
  WHERE NOT EXISTS (
    SELECT FROM journal_cloud_private.recovery_email_reminders q
    WHERE q.user_id = c.user_id AND q.deadline = c.deadline
  )
  ORDER BY c.deadline, c.user_id
  LIMIT 100
  ON CONFLICT (user_id, deadline) DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END;
$queue$;
REVOKE ALL ON FUNCTION journal_cloud_private.queue_recovery_email_reminders()
  FROM PUBLIC, anon, authenticated, service_role;

-- Exercise the queue against synthetic candidates without selecting real accounts.
SAVEPOINT queue_checks;
CREATE OR REPLACE VIEW journal_cloud_private.recovery_email_candidates WITH (security_invoker=true) AS
SELECT current_setting('journal.test.reminder_user')::uuid AS user_id,
       current_setting('journal.test.reminder_deadline')::timestamptz AS deadline;

DO $checks$
DECLARE
  account uuid := gen_random_uuid();
  due timestamptz := statement_timestamp() + interval '2 days';
  added integer;
  client_role text;
BEGIN
  FOREACH client_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_function_privilege(client_role, 'journal_cloud_private.queue_recovery_email_reminders()', 'EXECUTE')
      OR has_table_privilege(client_role, 'journal_cloud_private.recovery_email_candidates', 'SELECT')
      OR has_table_privilege(client_role, 'journal_cloud_private.recovery_email_reminders',
                             'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
      RAISE EXCEPTION 'Unexpected reminder permissions for %', client_role;
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass
      AND NOT tgisinternal AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'Review new Auth triggers before creating the rollback fixture';
  END IF;
  INSERT INTO auth.users(id) VALUES (account);
  PERFORM set_config('journal.test.reminder_user', account::text, true);
  PERFORM set_config('journal.test.reminder_deadline', due::text, true);
  added := journal_cloud_private.queue_recovery_email_reminders();
  IF added <> 1 THEN RAISE EXCEPTION 'Expected one queued reminder'; END IF;
  added := journal_cloud_private.queue_recovery_email_reminders();
  IF added <> 0 THEN RAISE EXCEPTION 'Retry added a duplicate'; END IF;
  PERFORM set_config('journal.test.reminder_deadline', (due + interval '90 days')::text, true);
  added := journal_cloud_private.queue_recovery_email_reminders();
  IF added <> 1 THEN RAISE EXCEPTION 'Distinct recovery deadline was skipped'; END IF;
END;
$checks$;
ROLLBACK TO SAVEPOINT queue_checks;
RELEASE SAVEPOINT queue_checks;

DO $verify$
BEGIN
  IF EXISTS (SELECT FROM journal_cloud_private.recovery_email_reminders)
    OR strpos(pg_get_viewdef('journal_cloud_private.recovery_email_candidates'::regclass),
              'journal.test.reminder_') > 0 THEN
    RAISE EXCEPTION 'Reminder queue fixture rollback failed';
  END IF;
END;
$verify$;
COMMIT;
SELECT to_regprocedure('journal_cloud_private.queue_recovery_email_reminders()') IS NOT NULL
  AS recovery_email_queue_ready;
