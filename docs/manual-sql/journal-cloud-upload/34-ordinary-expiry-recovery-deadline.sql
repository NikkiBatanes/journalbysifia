-- Run once in the siFia Supabase SQL Editor as postgres after Step 33.
-- Internal billing check only. Synthetic billing records roll back. No file or device changes.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE FUNCTION journal_cloud_private.ordinary_expiry_recovery_deadline(p_owner uuid)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $deadline$
  SELECT s.last_verified_access_end_at + interval '2160 hours'
  FROM public.journal_cloud_entitlement_sources s
  JOIN public.journal_cloud_entitlements e ON e.user_id = s.owner_user_id
    AND e.source_provider = s.provider AND e.source_environment = s.environment
  JOIN public.journal_cloud_billing_events b ON b.provider = s.provider
    AND b.environment = s.environment AND b.external_event_id = s.last_event_id
    AND b.owner_user_id = s.owner_user_id
  JOIN public.journal_cloud_webhook_inbox i ON i.provider = b.provider
    AND i.environment = b.environment AND i.external_event_id = b.external_event_id
  WHERE s.owner_user_id = p_owner AND s.external_customer_id = p_owner::text
    AND s.provider = 'revenuecat' AND s.environment = 'PRODUCTION'
    AND s.entitlement_lookup_key = 'journal_cloud' AND NOT s.authoritative_active
    AND e.state = 'inactive' AND e.last_verified_at = s.last_verified_at
    AND b.event_type = 'EXPIRATION' AND b.reason = 'verified_ordinary_expiry'
    AND b.disposition = 'reconcile' AND i.disposition = 'reconcile'
    AND b.authoritative_active = false
    AND s.last_verified_access_end_at = b.authoritative_expires_at
    AND e.expires_at = b.authoritative_expires_at
    AND s.last_verified_access_end_at <= statement_timestamp()
    AND s.last_verified_access_end_at > statement_timestamp() - interval '2160 hours'
$deadline$;
REVOKE ALL ON FUNCTION journal_cloud_private.ordinary_expiry_recovery_deadline(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

SAVEPOINT temporary_accounts;
DO $checks$
DECLARE
  item record;
  account uuid;
  verified_end timestamptz;
  received timestamptz := statement_timestamp();
  deadline timestamptz;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D'
    AND tgrelid IN ('auth.users'::regclass, 'public.journal_cloud_webhook_inbox'::regclass,
      'public.journal_cloud_billing_events'::regclass, 'public.journal_cloud_entitlements'::regclass,
      'public.journal_cloud_entitlement_sources'::regclass)
    AND NOT (tgrelid = 'public.journal_cloud_entitlement_sources'::regclass
      AND tgfoid = 'journal_cloud_private.remember_verified_access_end()'::regprocedure
      AND tgname = 'remember_verified_access_end')) THEN
    RAISE EXCEPTION 'Unexpected billing or Auth trigger; review before testing';
  END IF;
  FOR item IN SELECT * FROM (VALUES
    ('just expired', 'PRODUCTION', interval '0 seconds', 'verified_ordinary_expiry', true),
    ('last second', 'PRODUCTION', interval '2159 hours 59 minutes 59 seconds', 'verified_ordinary_expiry', true),
    ('at deadline', 'PRODUCTION', interval '2160 hours', 'verified_ordinary_expiry', false),
    ('future', 'PRODUCTION', interval '-1 day', 'verified_ordinary_expiry', false),
    ('sandbox', 'SANDBOX', interval '1 day', 'verified_ordinary_expiry', false),
    ('unconfirmed reason', 'PRODUCTION', interval '1 day', 'journal_cloud_event', false)
  ) AS cases(label, env, elapsed, reason, eligible) LOOP
    account := gen_random_uuid();
    INSERT INTO auth.users(id) VALUES (account);
    verified_end := received - item.elapsed;
    PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-a',repeat('a',64),'RENEWAL',
      'reconcile','journal_cloud_event',item.env,account,account::text,'journal_cloud:monthly',
      verified_end - interval '1 month',true,verified_end,received - interval '1 minute');
    PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-b',repeat('b',64),'EXPIRATION',
      'reconcile',item.reason,item.env,account,account::text,'journal_cloud:monthly',
      received,false,verified_end,received);
    deadline := journal_cloud_private.ordinary_expiry_recovery_deadline(account);
    IF deadline IS DISTINCT FROM (CASE WHEN item.eligible THEN verified_end + interval '2160 hours' END) THEN
      RAISE EXCEPTION 'Unexpected recovery decision for %', item.label;
    END IF;
    IF item.eligible THEN
      PERFORM public.reconcile_journal_cloud_entitlement(account::text || '-c',repeat('c',64),'RENEWAL',
        'reconcile','journal_cloud_event',item.env,account,account::text,'journal_cloud:monthly',
        received,true,received + interval '30 days',received + interval '1 second');
      IF journal_cloud_private.ordinary_expiry_recovery_deadline(account) IS NOT NULL THEN
        RAISE EXCEPTION 'Renewal did not close the expired-period window';
      END IF;
    END IF;
  END LOOP;
END;
$checks$;
ROLLBACK TO SAVEPOINT temporary_accounts;
RELEASE SAVEPOINT temporary_accounts;
COMMIT;
SELECT to_regprocedure('journal_cloud_private.ordinary_expiry_recovery_deadline(uuid)') IS NOT NULL
  AS ordinary_expiry_deadline_ready;
