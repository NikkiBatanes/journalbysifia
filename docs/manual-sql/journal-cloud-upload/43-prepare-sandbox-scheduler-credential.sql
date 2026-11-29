-- Run the whole file manually in the siFia Supabase SQL Editor as postgres.
-- Creates one credential for the sandbox billing scheduler in Vault. Rerunning
-- returns the same SHA-256 fingerprint. Only the fingerprint is displayed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

DO $prepare$
DECLARE
  secret_name constant text := 'journal_cloud_sandbox_billing_schedule_v1';
  purpose constant text := 'Journal Cloud sandbox billing scheduler v1';
  existing_description text;
  existing_value text;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(secret_name, 0));
  IF EXISTS (
    SELECT 1 FROM (VALUES ('anon'), ('authenticated')) AS client(role_name)
    WHERE pg_catalog.has_schema_privilege(client.role_name, 'vault', 'USAGE')
      AND pg_catalog.has_column_privilege(client.role_name, 'vault.decrypted_secrets', 'decrypted_secret', 'SELECT')
  ) THEN
    RAISE EXCEPTION 'Review client read access to Vault before creating the scheduler credential';
  END IF;
  SELECT description, decrypted_secret INTO existing_description, existing_value
    FROM vault.decrypted_secrets WHERE name = secret_name;
  IF NOT FOUND THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), secret_name, purpose);
  ELSIF existing_description IS DISTINCT FROM purpose OR existing_value IS NULL OR existing_value !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Scheduler credential name already in use. No credential was replaced';
  END IF;
END;
$prepare$;
COMMIT;

SELECT encode(extensions.digest(decrypted_secret, 'sha256'), 'hex') AS sandbox_scheduler_fingerprint
FROM vault.decrypted_secrets WHERE name = 'journal_cloud_sandbox_billing_schedule_v1';
