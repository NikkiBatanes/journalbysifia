-- Run the full file manually in the siFia Supabase SQL Editor as postgres.
-- Practice account only. Starts a 15-minute rehearsal after rollback of the
-- synthetic checks. Existing device enrollments and backup files are preserved.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

CREATE TABLE journal_cloud_private.practice_replacement_challenges (
  user_id uuid PRIMARY KEY REFERENCES journal_cloud_private.practice_vault_recovery(user_id) ON DELETE CASCADE,
  candidate bytea NOT NULL CHECK (octet_length(candidate) = 32),
  nonce uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE journal_cloud_private.practice_replacement_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.practice_replacement_challenges FORCE ROW LEVEL SECURITY;
REVOKE ALL ON journal_cloud_private.practice_replacement_challenges FROM PUBLIC,anon,authenticated,service_role;

-- The Edge Function authenticates the user. For completion it verifies BOTH
-- signatures over the same deployment, owner, vault, nonce and candidate key.
-- A supplied verifier has authority only if it matches the pinned database key.
CREATE FUNCTION public.journal_cloud_replace_practice_device(
  p_owner uuid, p_candidate bytea, p_challenge uuid, p_vault uuid, p_verifier bytea
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $replace$
DECLARE
  deadline timestamptz;
  vault uuid;
  pinned bytea;
  issued uuid;
BEGIN
  IF p_owner IS DISTINCT FROM 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24'::uuid
     OR octet_length(p_candidate) IS DISTINCT FROM 32 THEN RAISE insufficient_privilege; END IF;

  SELECT e.expires_at INTO deadline FROM public.journal_cloud_entitlements e
    JOIN auth.users u ON u.id = e.user_id
    WHERE e.user_id = p_owner AND u.email = 'test@sifia.app' AND u.email_confirmed_at IS NOT NULL
      AND e.state = 'active' AND e.source_environment = 'PRODUCTION' AND e.source_provider = 'revenuecat'
      AND e.last_verified_at = timestamptz '2000-01-01 00:07:00+00'
      AND NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources s WHERE s.owner_user_id = p_owner)
    FOR UPDATE OF e;
  IF deadline IS NULL OR deadline <= clock_timestamp() THEN RAISE insufficient_privilege; END IF;

  SELECT vault_id,recovery_verifier_v1 INTO vault,pinned FROM journal_cloud_private.practice_vault_recovery
    WHERE user_id = p_owner FOR SHARE;
  IF pinned IS NULL OR EXISTS (SELECT 1 FROM journal_cloud_private.upload_devices
    WHERE user_id = p_owner AND key_fingerprint = p_candidate) THEN RAISE insufficient_privilege; END IF;

  IF p_challenge IS NULL AND p_vault IS NULL AND p_verifier IS NULL THEN
    -- Only one outstanding request. Retry with the same device reuses its nonce.
    DELETE FROM journal_cloud_private.practice_replacement_challenges WHERE user_id = p_owner AND expires_at <= clock_timestamp();
    INSERT INTO journal_cloud_private.practice_replacement_challenges(user_id,candidate,nonce,expires_at)
      VALUES (p_owner,p_candidate,gen_random_uuid(),least(deadline,clock_timestamp() + interval '2 minutes'))
      ON CONFLICT (user_id) DO NOTHING;
    SELECT nonce INTO issued FROM journal_cloud_private.practice_replacement_challenges
      WHERE user_id = p_owner AND candidate = p_candidate AND expires_at > clock_timestamp();
    IF issued IS NULL THEN RAISE insufficient_privilege; END IF;
    RETURN jsonb_build_object('challengeId',issued,'vaultId',vault);
  END IF;

  IF p_vault IS DISTINCT FROM vault OR p_verifier IS DISTINCT FROM pinned THEN RAISE insufficient_privilege; END IF;
  DELETE FROM journal_cloud_private.practice_replacement_challenges
    WHERE user_id = p_owner AND candidate = p_candidate AND nonce = p_challenge AND expires_at > clock_timestamp()
      AND deadline > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  INSERT INTO journal_cloud_private.upload_devices(user_id,key_fingerprint) VALUES (p_owner,p_candidate)
    ON CONFLICT (user_id,key_fingerprint) DO NOTHING;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  RETURN jsonb_build_object('enrolled',true);
END;
$replace$;
REVOKE ALL ON FUNCTION public.journal_cloud_replace_practice_device(uuid,bytea,uuid,uuid,bytea) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.journal_cloud_replace_practice_device(uuid,bytea,uuid,uuid,bytea) TO service_role;

DO $window$
DECLARE qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D' AND tgrelid IN
     ('public.journal_cloud_entitlements'::regclass,'journal_cloud_private.upload_devices'::regclass))
     OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa)
     OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.practice_vault_recovery WHERE user_id = qa
       AND recovery_verifier_v1 = decode('dfa6cd148b265c74309e67cd5f8a45f22856b4d06271cc3b3ec8a13574d0cf9e','hex'))
     THEN RAISE EXCEPTION 'Expected the marked practice vault from Step 23'; END IF;
  UPDATE public.journal_cloud_entitlements SET expires_at = clock_timestamp() + interval '15 minutes'
    WHERE user_id = qa AND state = 'active' AND source_environment = 'PRODUCTION' AND source_provider = 'revenuecat'
      AND last_verified_at = timestamptz '2000-01-01 00:07:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected the marked QA entitlement'; END IF;
END;
$window$;

SAVEPOINT practice_checks;
DO $test$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  candidate bytea := extensions.gen_random_bytes(32);
  other_key bytea := extensions.gen_random_bytes(32);
  packet jsonb;
  nonce uuid;
  vault uuid;
  pinned bytea;
BEGIN
  SELECT recovery_verifier_v1 INTO STRICT pinned FROM journal_cloud_private.practice_vault_recovery WHERE user_id = qa;
  packet := public.journal_cloud_replace_practice_device(qa,candidate,NULL,NULL,NULL);
  nonce := (packet->>'challengeId')::uuid;
  vault := (packet->>'vaultId')::uuid;
  IF nonce IS NULL OR vault IS NULL OR public.journal_cloud_replace_practice_device(qa,candidate,NULL,NULL,NULL)
     IS DISTINCT FROM packet THEN RAISE EXCEPTION 'Expected repeatable pending request'; END IF;
  BEGIN
    PERFORM public.journal_cloud_replace_practice_device(qa,other_key,nonce,vault,pinned);
    RAISE EXCEPTION 'Candidate binding check failed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.journal_cloud_replace_practice_device(qa,candidate,nonce,vault,other_key);
    RAISE EXCEPTION 'Pinned verifier check failed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF public.journal_cloud_replace_practice_device(qa,candidate,nonce,vault,pinned)
     IS DISTINCT FROM '{"enrolled":true}'::jsonb THEN RAISE EXCEPTION 'Expected enrollment'; END IF;
  BEGIN
    PERFORM public.journal_cloud_replace_practice_device(qa,candidate,nonce,vault,pinned);
    RAISE EXCEPTION 'Replay check failed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE journal_cloud_private.upload_devices SET revoked_at=clock_timestamp() WHERE user_id=qa AND key_fingerprint=candidate;
  BEGIN
    PERFORM public.journal_cloud_replace_practice_device(qa,candidate,NULL,NULL,NULL);
    RAISE EXCEPTION 'Revoked installation accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  packet := public.journal_cloud_replace_practice_device(qa,other_key,NULL,NULL,NULL);
  UPDATE journal_cloud_private.practice_replacement_challenges SET expires_at = clock_timestamp() WHERE user_id = qa;
  BEGIN
    PERFORM public.journal_cloud_replace_practice_device(qa,other_key,(packet->>'challengeId')::uuid,vault,pinned);
    RAISE EXCEPTION 'Expired challenge accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$test$;
ROLLBACK TO SAVEPOINT practice_checks;
RELEASE SAVEPOINT practice_checks;
COMMIT;
SELECT has_function_privilege('service_role','public.journal_cloud_replace_practice_device(uuid,bytea,uuid,uuid,bytea)','EXECUTE')
  AND NOT has_function_privilege('anon','public.journal_cloud_replace_practice_device(uuid,bytea,uuid,uuid,bytea)','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.journal_cloud_replace_practice_device(uuid,bytea,uuid,uuid,bytea)','EXECUTE')
  AS practice_lost_device_enrollment_ready;
