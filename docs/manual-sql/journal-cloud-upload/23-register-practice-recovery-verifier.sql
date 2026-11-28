-- Run the entire file manually in the siFia Supabase SQL Editor as postgres.
-- Pins the public verification key derived on the original QA iPhone simulator.
-- The saved recovery code and vault decryption key stay on the simulator.
-- Safe to repeat for the same vault and public key.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $register$
DECLARE
  qa constant uuid := 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24';
  vault constant uuid := '1e2fe87e-b9a4-4b54-939e-7d33512a9a82';
  digest constant bytea := decode('6287c867000806c94f201eff6d6e154aa4cb335b757459df08dc9e4c04d30d26', 'hex');
  verifier constant bytea := decode('dfa6cd148b265c74309e67cd5f8a45f22856b4d06271cc3b3ec8a13574d0cf9e', 'hex');
  target constant regclass := 'journal_cloud_private.practice_vault_recovery'::regclass;
  pinned bytea;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = qa AND email = 'test@sifia.app' AND email_confirmed_at IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM public.journal_cloud_entitlements WHERE user_id = qa
       AND last_verified_at = timestamptz '2000-01-01 00:07:00+00')
     OR EXISTS (SELECT 1 FROM public.journal_cloud_entitlement_sources WHERE owner_user_id = qa) THEN
    RAISE EXCEPTION 'Expected the marked practice account';
  END IF;
  LOCK TABLE journal_cloud_private.practice_vault_recovery IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = target AND relrowsecurity AND relforcerowsecurity)
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = target AND NOT tgisinternal AND tgenabled <> 'D')
     OR NOT EXISTS (SELECT 1 FROM journal_cloud_private.practice_vault_recovery
       WHERE user_id = qa AND vault_id = vault AND key_digest = digest) THEN
    RAISE EXCEPTION 'Expected the protected practice table and the simulator-verified vault';
  END IF;
  ALTER TABLE journal_cloud_private.practice_vault_recovery
    ADD COLUMN IF NOT EXISTS recovery_verifier_v1 bytea CHECK (octet_length(recovery_verifier_v1) = 32);
  SELECT recovery_verifier_v1 INTO STRICT pinned FROM journal_cloud_private.practice_vault_recovery WHERE user_id = qa;
  IF pinned IS NULL THEN
    UPDATE journal_cloud_private.practice_vault_recovery SET recovery_verifier_v1 = verifier
      WHERE user_id = qa AND vault_id = vault AND key_digest = digest AND recovery_verifier_v1 IS NULL;
  ELSIF pinned IS DISTINCT FROM verifier THEN
    RAISE EXCEPTION 'This practice vault already has a different verifier';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_cloud_private.practice_vault_recovery WHERE user_id = qa
      AND vault_id = vault AND key_digest = digest AND recovery_verifier_v1 = verifier) THEN
    RAISE EXCEPTION 'Practice verifier registration failed';
  END IF;
END;
$register$;
COMMIT;

SELECT EXISTS (SELECT 1 FROM journal_cloud_private.practice_vault_recovery
  WHERE user_id = 'b3eede3c-b313-4d8d-baa4-054d2d9f0b24'
    AND vault_id = '1e2fe87e-b9a4-4b54-939e-7d33512a9a82'
    AND recovery_verifier_v1 = decode('dfa6cd148b265c74309e67cd5f8a45f22856b4d06271cc3b3ec8a13574d0cf9e', 'hex')
) AS practice_recovery_verifier_registered;
