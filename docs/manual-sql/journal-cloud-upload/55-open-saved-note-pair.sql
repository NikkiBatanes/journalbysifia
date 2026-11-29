-- Run manually in siFia Supabase SQL Editor. Opens one hour for the saved-note
-- rehearsal login. A repeat renews only this fixture. No storage objects are changed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $open$
DECLARE
  qa constant uuid := 'cec56f15-6a72-428a-bf78-a7ac123b701b';
  marker constant timestamptz := '2000-01-01 00:55:00+00';
BEGIN
  PERFORM 1 FROM auth.users WHERE id = qa AND email = 'journal-note-pair-qa-55@example.org'
    AND email_confirmed_at IS NOT NULL AND raw_app_meta_data->>'journal_rehearsal' = 'saved-note-pair-55'
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the confirmed saved-note QA login'; END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.journal_cloud_entitlements'::regclass
        AND NOT tgisinternal AND tgenabled <> 'D')
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
    THEN RAISE EXCEPTION 'Expected a dedicated fixture without billing activity'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = qa)
    AND (EXISTS (SELECT 1 FROM journal_cloud_private.vaults WHERE user_id = qa)
      OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices WHERE user_id = qa)
      OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = qa))
    THEN RAISE EXCEPTION 'Unexpected existing vault or allocation'; END IF;
  INSERT INTO public.journal_cloud_entitlements(user_id,state,source_provider,source_environment,last_verified_at,expires_at)
    VALUES (qa,'active','revenuecat','PRODUCTION',marker,clock_timestamp() + interval '1 hour')
    ON CONFLICT (user_id) DO UPDATE SET expires_at = excluded.expires_at
    WHERE journal_cloud_entitlements.last_verified_at = marker
      AND journal_cloud_entitlements.state = 'active' AND journal_cloud_entitlements.source_provider = 'revenuecat'
      AND journal_cloud_entitlements.source_environment = 'PRODUCTION';
  IF NOT FOUND THEN RAISE EXCEPTION 'Existing grant is outside this rehearsal'; END IF;
END;
$open$;
COMMIT;
SELECT EXISTS (SELECT 1 FROM public.journal_cloud_entitlements
  WHERE user_id = 'cec56f15-6a72-428a-bf78-a7ac123b701b' AND state = 'active'
    AND last_verified_at = timestamptz '2000-01-01 00:55:00+00' AND expires_at > statement_timestamp()
) AS saved_note_pair_window_ready;
