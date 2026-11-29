-- Run once as postgres in the siFia Supabase SQL Editor after Step 50.
-- Install a service-only repair for a missing or inconsistent access record.
-- The scheduler remains read-only. Only transient synthetic users are tested.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE FUNCTION public.journal_cloud_restore_verified_grant(
  p_owner uuid, p_expected_event text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $repair$
DECLARE
  s public.journal_cloud_entitlement_sources%ROWTYPE;
  g public.journal_cloud_entitlements%ROWTYPE;
  desired public.journal_cloud_entitlement_state;
BEGIN
  -- Take locks in the webhook writer's order. The event must still be current.
  SELECT * INTO s FROM public.journal_cloud_entitlement_sources
    WHERE owner_user_id = p_owner AND external_customer_id = p_owner::text
      AND provider = 'revenuecat' AND environment = 'PRODUCTION'
      AND entitlement_lookup_key = 'journal_cloud' FOR UPDATE;
  IF NOT FOUND OR s.last_event_id IS DISTINCT FROM p_expected_event THEN RETURN 'source_unavailable'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.journal_cloud_billing_events b
    JOIN public.journal_cloud_webhook_inbox i USING (provider, environment, external_event_id)
    WHERE b.provider = s.provider AND b.environment = s.environment AND b.external_event_id = s.last_event_id
      AND b.owner_user_id = s.owner_user_id AND b.disposition = 'reconcile' AND i.disposition = 'reconcile'
      AND i.payload_sha256 = b.payload_sha256 AND i.processed_at = b.processed_at
      AND b.processed_at = s.last_verified_at AND b.authoritative_active = s.authoritative_active
      AND b.authoritative_expires_at IS NOT DISTINCT FROM s.authoritative_expires_at
    FOR SHARE OF i,b
  ) THEN RETURN 'source_unavailable'; END IF;

  desired := CASE WHEN s.authoritative_active THEN 'active' ELSE 'inactive' END;
  INSERT INTO public.journal_cloud_entitlements
    (user_id,state,source_provider,source_environment,expires_at,last_verified_at)
  VALUES (p_owner,desired,s.provider,s.environment,s.authoritative_expires_at,s.last_verified_at)
  ON CONFLICT (user_id) DO NOTHING;
  IF FOUND THEN RETURN 'repaired'; END IF;
  SELECT * INTO STRICT g FROM public.journal_cloud_entitlements WHERE user_id = p_owner FOR UPDATE;
  IF g.source_provider <> s.provider OR g.source_environment <> s.environment
    OR g.last_verified_at > s.last_verified_at THEN RETURN 'conflict'; END IF;
  IF g.state = desired AND g.expires_at IS NOT DISTINCT FROM s.authoritative_expires_at
    AND g.last_verified_at = s.last_verified_at THEN RETURN 'matched'; END IF;
  UPDATE public.journal_cloud_entitlements SET state = desired, expires_at = s.authoritative_expires_at,
    last_verified_at = s.last_verified_at, updated_at = now() WHERE user_id = p_owner;
  RETURN 'repaired';
END;
$repair$;

REVOKE ALL ON FUNCTION public.journal_cloud_restore_verified_grant(uuid,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_restore_verified_grant(uuid,text) TO service_role;

-- All fixture changes are discarded before deployment commits.
SAVEPOINT synthetic_repair;
DO $verify$
DECLARE
  owner_id uuid := gen_random_uuid();
  event_id text := owner_id::text || '-active';
  t timestamptz := statement_timestamp();
  paid_end timestamptz := t + interval '30 days';
  fn regprocedure := 'public.journal_cloud_restore_verified_grant(uuid,text)'::regprocedure;
BEGIN
  IF has_function_privilege('anon',fn,'EXECUTE') OR has_function_privilege('authenticated',fn,'EXECUTE')
     OR NOT has_function_privilege('service_role',fn,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected grant repair permission'; END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass, 'public.journal_cloud_webhook_inbox'::regclass,
      'public.journal_cloud_billing_events'::regclass, 'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN
    RAISE EXCEPTION 'Unexpected billing or Auth trigger; review before testing';
  END IF;
  INSERT INTO auth.users(id) VALUES (owner_id);
  PERFORM public.reconcile_journal_cloud_entitlement(event_id,repeat('a',64),'RENEWAL','reconcile',
    'journal_cloud_event','SANDBOX',owner_id,owner_id::text,NULL,t,true,paid_end,t);
  IF public.journal_cloud_restore_verified_grant(owner_id,event_id) <> 'source_unavailable'
    OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = owner_id)
    THEN RAISE EXCEPTION 'Sandbox isolation failed'; END IF;
  PERFORM public.reconcile_journal_cloud_entitlement(event_id,repeat('a',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',owner_id,owner_id::text,NULL,t,true,paid_end,t);
  DELETE FROM public.journal_cloud_entitlements WHERE user_id = owner_id;
  IF public.journal_cloud_restore_verified_grant(owner_id,'outdated') <> 'source_unavailable' THEN RAISE EXCEPTION 'Stale observation accepted'; END IF;
  IF public.journal_cloud_restore_verified_grant(owner_id,event_id) <> 'repaired' THEN RAISE EXCEPTION 'Missing grant repair failed'; END IF;
  IF public.journal_cloud_restore_verified_grant(owner_id,event_id) <> 'matched' THEN RAISE EXCEPTION 'Repeat repair failed'; END IF;
  UPDATE public.journal_cloud_entitlements SET state = 'inactive', expires_at = NULL WHERE user_id = owner_id;
  IF public.journal_cloud_restore_verified_grant(owner_id,event_id) <> 'repaired' THEN RAISE EXCEPTION 'Stale grant repair failed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = owner_id AND state = 'active'
    AND expires_at = paid_end AND last_verified_at = t) THEN RAISE EXCEPTION 'Verified access dates were lost'; END IF;
  UPDATE public.journal_cloud_entitlements SET last_verified_at = t + interval '1 second' WHERE user_id = owner_id;
  IF public.journal_cloud_restore_verified_grant(owner_id,event_id) <> 'conflict' THEN RAISE EXCEPTION 'Newer grant overwritten'; END IF;
  UPDATE public.journal_cloud_webhook_inbox SET disposition = 'quarantine'
    WHERE provider = 'revenuecat' AND external_event_id = event_id AND environment = 'PRODUCTION';
  IF public.journal_cloud_restore_verified_grant(owner_id,event_id) <> 'source_unavailable' THEN RAISE EXCEPTION 'Quarantined evidence accepted'; END IF;
  -- Ordinary expiry must keep its original recovery deadline after a grant repair.
  event_id := owner_id::text || '-expired';
  PERFORM public.reconcile_journal_cloud_entitlement(owner_id::text || '-prior',repeat('b',64),'RENEWAL','reconcile',
    'journal_cloud_event','PRODUCTION',owner_id,owner_id::text,NULL,t,true,t,t + interval '2 seconds');
  PERFORM public.reconcile_journal_cloud_entitlement(event_id,repeat('c',64),'EXPIRATION','reconcile',
    'verified_ordinary_expiry','PRODUCTION',owner_id,owner_id::text,NULL,t,false,t,t + interval '3 seconds');
  DELETE FROM public.journal_cloud_entitlements WHERE user_id = owner_id;
  IF public.journal_cloud_restore_verified_grant(owner_id,event_id) <> 'repaired' THEN RAISE EXCEPTION 'Expired grant repair failed'; END IF;
  IF journal_cloud_private.ordinary_expiry_recovery_deadline(owner_id) IS DISTINCT FROM t + interval '2160 hours'
    THEN RAISE EXCEPTION 'Recovery deadline changed during repair'; END IF;
END;
$verify$;
ROLLBACK TO SAVEPOINT synthetic_repair;
RELEASE SAVEPOINT synthetic_repair;
COMMIT;
SELECT to_regprocedure('public.journal_cloud_restore_verified_grant(uuid,text)') IS NOT NULL
  AS verified_billing_grant_repair_ready;
