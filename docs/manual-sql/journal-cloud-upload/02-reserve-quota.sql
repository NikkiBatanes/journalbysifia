-- Run the whole file manually in the siFia Supabase SQL Editor as postgres.
-- Replace the single placeholder in your editor copy with the same QA email as 01.
-- Creates private accounting only. The tests reserve numbers of bytes, not files.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

DO $guard$
DECLARE
  fixture_email constant text := 'REPLACE_WITH_REHEARSAL_EMAIL';
  fixture_id uuid;
BEGIN
  IF current_user <> 'postgres' OR fixture_email !~ '^journal-recovery-qa-[0-9a-f]{8}@example[.]org$' THEN
    RAISE EXCEPTION 'Run as postgres using the dedicated rehearsal email from 01';
  END IF;
  SELECT id INTO STRICT fixture_id FROM auth.users WHERE email = fixture_email FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = fixture_id)
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.journal_cloud_entitlements'::regclass
                AND NOT tgisinternal AND tgenabled <> 'D') THEN
    RAISE EXCEPTION 'Fixture already has an entitlement or entitlement triggers need review';
  END IF;
  PERFORM set_config('journal_qa.fixture_id', fixture_id::text, true);
END;
$guard$;

CREATE SCHEMA journal_cloud_private;
REVOKE ALL ON SCHEMA journal_cloud_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE journal_cloud_private.quota_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  allocated_bytes bigint NOT NULL DEFAULT 0 CHECK (allocated_bytes >= 0)
);
CREATE TABLE journal_cloud_private.snapshot_reservations (
  user_id uuid NOT NULL REFERENCES journal_cloud_private.quota_accounts(user_id) ON DELETE CASCADE,
  snapshot_id uuid NOT NULL,
  ciphertext_bytes bigint NOT NULL CHECK (ciphertext_bytes > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, snapshot_id)
);
ALTER TABLE journal_cloud_private.quota_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.quota_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.snapshot_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.snapshot_reservations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA journal_cloud_private FROM PUBLIC, anon, authenticated, service_role;

-- Internal primitive for a future device-authorized upload operation. A reservation
-- remains charged until a trusted operation releases it after accounting for stored bytes.
CREATE FUNCTION journal_cloud_private.reserve_snapshot(p_snapshot_id uuid, p_ciphertext_bytes bigint)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $reserve$
DECLARE
  owner_id constant uuid := auth.uid();
  byte_limit bigint;
  entitlement_expiry timestamptz;
  previous_bytes bigint;
BEGIN
  IF owner_id IS NULL THEN
    RAISE EXCEPTION 'A signed-in owner is required' USING ERRCODE = '42501';
  END IF;
  IF p_snapshot_id IS NULL OR p_ciphertext_bytes IS NULL OR p_ciphertext_bytes <= 0 THEN
    RAISE EXCEPTION 'A snapshot ID and positive byte count are required' USING ERRCODE = '22023';
  END IF;
  SELECT storage_limit_bytes, expires_at INTO byte_limit, entitlement_expiry
    FROM public.journal_cloud_entitlements WHERE user_id = owner_id FOR SHARE;
  IF NOT FOUND OR NOT public.journal_cloud_has_upload_entitlement() THEN
    RAISE EXCEPTION 'Active Journal Cloud is required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO journal_cloud_private.quota_accounts (user_id) VALUES (owner_id)
    ON CONFLICT (user_id) DO NOTHING;
  -- Serialize requests for this owner, including two attempts with the same ID.
  PERFORM 1 FROM journal_cloud_private.quota_accounts WHERE user_id = owner_id FOR UPDATE;
  IF entitlement_expiry <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Journal Cloud expired' USING ERRCODE = '42501';
  END IF;
  SELECT ciphertext_bytes INTO previous_bytes FROM journal_cloud_private.snapshot_reservations
    WHERE user_id = owner_id AND snapshot_id = p_snapshot_id;
  IF FOUND THEN
    IF previous_bytes <> p_ciphertext_bytes THEN
      RAISE EXCEPTION 'Snapshot size differs from its reservation' USING ERRCODE = '22023';
    END IF;
    RETURN p_snapshot_id;
  END IF;
  UPDATE journal_cloud_private.quota_accounts SET allocated_bytes = allocated_bytes + p_ciphertext_bytes
    WHERE user_id = owner_id AND p_ciphertext_bytes <= byte_limit - allocated_bytes;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal Cloud storage limit reached' USING ERRCODE = '23514';
  END IF;
  INSERT INTO journal_cloud_private.snapshot_reservations (user_id, snapshot_id, ciphertext_bytes)
    VALUES (owner_id, p_snapshot_id, p_ciphertext_bytes);
  RETURN p_snapshot_id;
END;
$reserve$;
REVOKE ALL ON FUNCTION journal_cloud_private.reserve_snapshot(uuid,bigint) FROM PUBLIC, anon, authenticated, service_role;

SAVEPOINT rehearsal;
DO $test$
DECLARE
  fixture_id constant uuid := current_setting('journal_qa.fixture_id')::uuid;
  first_id constant uuid := gen_random_uuid();
  second_id constant uuid := gen_random_uuid();
  byte_limit bigint;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', fixture_id::text, true);
  BEGIN
    PERFORM journal_cloud_private.reserve_snapshot(first_id, 1);
    RAISE EXCEPTION 'Unpaid reservation accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  INSERT INTO public.journal_cloud_entitlements
    (user_id, state, source_provider, source_environment, expires_at, last_verified_at)
    VALUES (fixture_id, 'active', 'revenuecat', 'PRODUCTION', now() + interval '1 hour', now())
    RETURNING storage_limit_bytes INTO byte_limit;
  IF journal_cloud_private.reserve_snapshot(first_id, 1) IS DISTINCT FROM first_id THEN
    RAISE EXCEPTION 'First reservation failed';
  END IF;
  PERFORM journal_cloud_private.reserve_snapshot(first_id, 1);
  BEGIN
    PERFORM journal_cloud_private.reserve_snapshot(first_id, 2);
    RAISE EXCEPTION 'Changed retry size accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM journal_cloud_private.reserve_snapshot(second_id, 0);
    RAISE EXCEPTION 'Empty reservation accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM journal_cloud_private.reserve_snapshot(second_id, byte_limit - 1);
  BEGIN
    PERFORM journal_cloud_private.reserve_snapshot(gen_random_uuid(), 1);
    RAISE EXCEPTION 'Over-limit reservation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT allocated_bytes FROM journal_cloud_private.quota_accounts WHERE user_id = fixture_id)
       IS DISTINCT FROM byte_limit
    OR (SELECT count(*) FROM journal_cloud_private.snapshot_reservations WHERE user_id = fixture_id) <> 2
    OR (SELECT sum(ciphertext_bytes) FROM journal_cloud_private.snapshot_reservations WHERE user_id = fixture_id)
       IS DISTINCT FROM byte_limit::numeric THEN
    RAISE EXCEPTION 'Reservation accounting mismatch';
  END IF;
  UPDATE public.journal_cloud_entitlements SET state = 'inactive' WHERE user_id = fixture_id;
  BEGIN
    PERFORM journal_cloud_private.reserve_snapshot(first_id, 1);
    RAISE EXCEPTION 'Inactive entitlement accepted on retry';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
ROLLBACK TO SAVEPOINT rehearsal;
RELEASE SAVEPOINT rehearsal;

DO $verify$
DECLARE
  fixture_id constant uuid := current_setting('journal_qa.fixture_id')::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = fixture_id)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.quota_accounts WHERE user_id = fixture_id)
    OR EXISTS (SELECT 1 FROM journal_cloud_private.snapshot_reservations WHERE user_id = fixture_id) THEN
    RAISE EXCEPTION 'Synthetic fixture persisted';
  END IF;
  IF EXISTS (SELECT 1 FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS client(role_name)
    WHERE has_schema_privilege(role_name, 'journal_cloud_private', 'USAGE')
      OR has_function_privilege(role_name, 'journal_cloud_private.reserve_snapshot(uuid,bigint)', 'EXECUTE')) THEN
    RAISE EXCEPTION 'Private quota permissions need review';
  END IF;
END;
$verify$;
COMMIT;

SELECT to_regprocedure('journal_cloud_private.reserve_snapshot(uuid,bigint)') IS NOT NULL
  AS quota_reservation_function_exists;
