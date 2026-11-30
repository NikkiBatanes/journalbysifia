-- Run the whole file in the siFia Supabase SQL Editor as postgres after Step 66.
-- Read-only preview. Returns counts only. No email, queue, schedule or schema change.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '25s';

WITH live_accounts AS (
  SELECT journal_cloud_private.subscriber_backup_access(e.user_id) AS access_state,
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
), examples(access_state, remaining, contactable, has_backup, expected) AS (
  VALUES
    ('recovery_only', interval '168 hours', true, true, true),
    ('recovery_only', interval '168 hours 1 second', true, true, false),
    ('recovery_only', interval '1 second', true, true, true),
    ('recovery_only', interval '0 seconds', true, true, false),
    ('recovery_only', interval '-1 second', true, true, false),
    ('recovery_only', NULL::interval, true, true, false),
    ('active', interval '1 day', true, true, false),
    ('inactive', interval '1 day', true, true, false),
    ('recovery_only', interval '1 day', false, true, false),
    ('recovery_only', interval '1 day', true, false, false)
), inputs AS (
  SELECT access_state, deadline, contactable, has_backup, NULL::boolean AS expected
  FROM live_accounts
  UNION ALL
  SELECT access_state, statement_timestamp() + remaining, contactable, has_backup, expected
  FROM examples
), decisions AS (
  SELECT expected, (access_state = 'recovery_only' AND contactable AND has_backup
    AND deadline > statement_timestamp()
    AND deadline <= statement_timestamp() + interval '168 hours') IS TRUE AS eligible
  FROM inputs
)
SELECT jsonb_build_object(
  'eligible_accounts', count(*) FILTER (WHERE expected IS NULL AND eligible),
  'example_checks_passed', bool_and(eligible = expected) FILTER (WHERE expected IS NOT NULL)
) AS recovery_email_preview
FROM decisions;
COMMIT;
