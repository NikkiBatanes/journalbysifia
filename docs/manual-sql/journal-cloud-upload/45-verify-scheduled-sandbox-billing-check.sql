-- Run manually as postgres about two minutes after Step 44.
-- Read the private completion record and the delivery status for this single job.
WITH job AS (
  SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'journal-cloud-sandbox-recovery-once' AND username = current_user) AS pending
)
SELECT jsonb_build_object(
  'schedule_pending', job.pending,
  'request_submitted', q.request_id IS NOT NULL,
  'response_received', r.id IS NOT NULL,
  'http_status', r.status_code,
  -- Only report recognized messages. The gateway can return text or HTML.
  'delivery_detail', CASE
    WHEN r.id IS NULL THEN 'no_retained_response'
    WHEN r.timed_out THEN 'delivery_timed_out'
    WHEN r.status_code = 503 AND r.content LIKE '%Scheduled check unavailable%' THEN 'worker_database_call_failed'
    WHEN r.status_code = 503 AND r.content LIKE '%Scheduler unavailable%' THEN 'worker_configuration_missing'
    WHEN r.status_code = 503 AND r.content LIKE '%Claim unavailable%' THEN 'unexpected_claim_result'
    WHEN r.status_code = 503 AND r.content LIKE '%Result unavailable%' THEN 'completion_record_unavailable'
    WHEN r.content LIKE '%BOOT_ERROR%' THEN 'worker_boot_error'
    WHEN r.status_code = 202 THEN 'dispatch_declined'
    WHEN r.status_code = 200 THEN 'delivered'
    ELSE 'other_response'
  END,
  'worker_claimed', q.claimed_at IS NOT NULL,
  'worker_status', q.result_status,
  'matched', q.matched, 'reconciled', q.reconciled, 'failed', q.failed,
  'scheduled_sandbox_check_passed', COALESCE(
    NOT job.pending AND q.request_id IS NOT NULL AND q.claimed_at IS NOT NULL AND q.finished_at IS NOT NULL
    AND q.result_status = 200 AND q.failed = 0 AND q.matched + q.reconciled = 2, false)
) AS scheduled_sandbox_billing_result
FROM journal_cloud_private.sandbox_billing_schedule_check q CROSS JOIN job
LEFT JOIN net._http_response r ON r.id = q.request_id
WHERE q.singleton;
