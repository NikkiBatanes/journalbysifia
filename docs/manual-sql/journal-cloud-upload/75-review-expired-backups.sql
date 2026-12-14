-- Operator review after Steps 73 and 74. Shows billing deadlines, confirmed storage and reminder status.
-- Report candidates whose current production billing records agree on ordinary expiry.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '25s';

WITH eligible AS (
  SELECT e.user_id, s.last_verified_access_end_at + interval '2160 hours' AS recovery_deadline
  FROM public.journal_cloud_entitlements e
  JOIN public.journal_cloud_entitlement_sources s ON s.owner_user_id=e.user_id
    AND s.provider=e.source_provider AND s.environment=e.source_environment
    AND s.last_verified_at=e.last_verified_at AND s.authoritative_expires_at=e.expires_at
  JOIN public.journal_cloud_billing_events b ON b.provider=s.provider AND b.environment=s.environment
    AND b.external_event_id=s.last_event_id AND b.owner_user_id=e.user_id AND b.processed_at=s.last_verified_at
  JOIN public.journal_cloud_webhook_inbox i ON i.provider=b.provider AND i.environment=b.environment
    AND i.external_event_id=b.external_event_id AND i.payload_sha256=b.payload_sha256 AND i.processed_at=b.processed_at
  WHERE s.provider='revenuecat' AND s.environment='PRODUCTION' AND s.external_customer_id=e.user_id::text
    AND s.entitlement_lookup_key='journal_cloud' AND NOT s.authoritative_active AND e.state='inactive'
    AND b.event_type='EXPIRATION' AND b.reason='verified_ordinary_expiry' AND NOT b.authoritative_active
    AND b.disposition='reconcile' AND i.disposition='reconcile'
    AND s.last_verified_access_end_at=b.authoritative_expires_at AND e.expires_at=b.authoritative_expires_at
    AND s.last_verified_access_end_at + interval '2160 hours' <= statement_timestamp()
), inventory AS (
SELECT e.user_id, e.recovery_deadline, count(*) AS confirmed_versions, sum(r.ciphertext_bytes) AS confirmed_bytes
  FROM eligible e JOIN journal_cloud_private.snapshot_reservations r USING(user_id)
  JOIN journal_cloud_private.verified_snapshot_objects v USING(user_id,snapshot_id)
  JOIN storage.objects o ON o.id=v.object_id AND o.bucket_id='journal-cloud-backups'
    AND o.name=e.user_id::text || '/' || r.snapshot_id::text || '.bin' AND o.metadata->>'size'=r.ciphertext_bytes::text
  GROUP BY e.user_id,e.recovery_deadline
)
SELECT i.*,
  coalesce(first_notice.delivery_state, 'never_queued') AS service_ended_email,
  coalesce(final_notice.delivery_state, 'never_queued') AS final_week_email
FROM inventory i
LEFT JOIN journal_cloud_private.recovery_email_reminders first_notice
  ON first_notice.user_id=i.user_id AND first_notice.deadline=i.recovery_deadline AND first_notice.notice_kind='service_ended'
LEFT JOIN journal_cloud_private.recovery_email_reminders final_notice
  ON final_notice.user_id=i.user_id AND final_notice.deadline=i.recovery_deadline AND final_notice.notice_kind='final_week'
ORDER BY i.recovery_deadline,i.user_id;
COMMIT;
