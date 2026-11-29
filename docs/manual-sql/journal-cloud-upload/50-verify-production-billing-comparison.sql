-- Run manually in siFia Supabase SQL Editor after Step 49 has had time to run (about 3 minutes).
-- Read only. Returns scheduler status and aggregate counts.
SELECT jsonb_build_object(
  'schedule_active', EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'journal-cloud-production-billing-comparison' AND active),
  'last_attempt_at', last_attempt_at, 'last_completed_at', last_completed_at,
  'matched', last_matched, 'mismatched', last_mismatched,
  'failures_since_last_page', failures_since_page, 'next_due_at', due_at
) AS production_billing_comparison
FROM journal_cloud_private.production_billing_check WHERE singleton;
