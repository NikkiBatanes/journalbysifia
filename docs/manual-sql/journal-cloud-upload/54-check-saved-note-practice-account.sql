-- Run manually in the siFia Supabase SQL Editor. This single SELECT checks
-- the shared practice account before a saved Session Note transfer.
WITH fixture AS (
  SELECT id FROM auth.users
  WHERE id = 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24'::uuid
    AND email = 'test@sifia.app' AND email_confirmed_at IS NOT NULL
), grant_info AS (
  SELECT e.state, e.expires_at, e.storage_limit_bytes, q.allocated_bytes
  FROM fixture f JOIN public.journal_cloud_entitlements e ON e.user_id = f.id
  LEFT JOIN journal_cloud_private.quota_accounts q ON q.user_id = f.id
  WHERE e.source_environment = 'PRODUCTION' AND e.source_provider = 'revenuecat'
    AND e.last_verified_at = timestamptz '2000-01-01 00:07:00+00'
)
SELECT jsonb_build_object(
  'practice_account_found', EXISTS (SELECT 1 FROM fixture),
  'marked_grant_found', EXISTS (SELECT 1 FROM grant_info),
  'grant_window_open', EXISTS (SELECT 1 FROM grant_info WHERE state = 'active'
    AND (expires_at IS NULL OR expires_at > statement_timestamp())),
  'billing_source_present', EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources s
    JOIN fixture f ON f.id = s.owner_user_id),
  'enrolled_devices', (SELECT count(*) FROM journal_cloud_private.upload_devices d
    JOIN fixture f ON f.id = d.user_id WHERE d.revoked_at IS NULL),
  'wrapped_vault_present', EXISTS (SELECT 1 FROM journal_cloud_private.practice_vault_recovery v
    JOIN fixture f ON f.id = v.user_id),
  'quota_bytes_remaining', (SELECT storage_limit_bytes - allocated_bytes FROM grant_info),
  'private_bucket_limit_bytes', (SELECT file_size_limit FROM storage.buckets
    WHERE id = 'journal-cloud-signed-practice' AND public IS FALSE),
  'confirmed_uploads', (SELECT count(*) FROM journal_cloud_private.snapshot_uploads u
    JOIN fixture f ON f.id = u.user_id)
) AS saved_note_practice_status;
