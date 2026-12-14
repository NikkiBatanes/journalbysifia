-- Manual rollout after 72. Creates empty deletion bookkeeping.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';

DO $baseline$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid=
      'journal_cloud_private.reserve_snapshot_for_owner(uuid,uuid,bigint)'::regprocedure) IS DISTINCT FROM '6e43b689afb948df257c27ebe577a034'
    OR (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid=
      'public.journal_cloud_page_subscriber_backups(uuid,bytea,uuid,uuid)'::regprocedure) IS DISTINCT FROM 'cf1c0c247b47f457cf120ab7a58965a3'
    THEN RAISE EXCEPTION 'Review the current quota or pagination function before applying'; END IF;
END;
$baseline$;

CREATE TABLE journal_cloud_private.removed_subscriber_versions (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  snapshot_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  ciphertext_bytes bigint NOT NULL CHECK (ciphertext_bytes > 0),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  PRIMARY KEY(user_id, snapshot_id)
);
ALTER TABLE journal_cloud_private.removed_subscriber_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_cloud_private.removed_subscriber_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON journal_cloud_private.removed_subscriber_versions FROM PUBLIC,anon,authenticated,service_role;

-- Check retired IDs under the quota lock before charging or returning an existing reservation.
CREATE OR REPLACE FUNCTION journal_cloud_private.reserve_snapshot_for_owner(
  owner_id uuid, p_snapshot_id uuid, p_ciphertext_bytes bigint
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $reserve$
DECLARE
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
    FROM public.journal_cloud_entitlements
    WHERE user_id = owner_id AND state = 'active' AND source_provider = 'revenuecat'
      AND source_environment = 'PRODUCTION'
      AND (expires_at IS NULL OR expires_at > pg_catalog.statement_timestamp()) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active Journal Cloud is required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO journal_cloud_private.quota_accounts (user_id) VALUES (owner_id)
    ON CONFLICT (user_id) DO NOTHING;
  -- Serialize requests for this owner, including two attempts with the same ID.
  PERFORM 1 FROM journal_cloud_private.quota_accounts WHERE user_id = owner_id FOR UPDATE;
  IF entitlement_expiry <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Journal Cloud expired' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT FROM journal_cloud_private.removed_subscriber_versions d
      WHERE d.user_id=owner_id AND d.snapshot_id=p_snapshot_id) THEN
    RAISE EXCEPTION 'Subscriber backup removed' USING ERRCODE='P0410';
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

CREATE FUNCTION public.journal_cloud_begin_subscriber_removal(p_owner uuid, p_fingerprint bytea, p_challenge uuid, p_snapshot uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE access_state text;
BEGIN
  UPDATE journal_cloud_private.upload_devices d SET history_challenge=NULL, history_challenge_expires_at=NULL
    FROM journal_cloud_private.vaults v WHERE d.user_id=p_owner AND v.user_id=d.user_id
      AND d.key_fingerprint=p_fingerprint AND d.revoked_at IS NULL AND d.history_challenge=p_challenge
      AND d.history_challenge_expires_at>clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM public.journal_cloud_entitlements WHERE user_id=p_owner FOR SHARE;
  access_state := journal_cloud_private.subscriber_backup_access(p_owner);
  IF NOT coalesce(access_state IN ('active','recovery_only'),false) THEN RAISE insufficient_privilege; END IF;
  PERFORM FROM journal_cloud_private.quota_accounts WHERE user_id=p_owner FOR UPDATE;
  IF EXISTS (SELECT FROM journal_cloud_private.removed_subscriber_versions WHERE user_id=p_owner AND snapshot_id=p_snapshot)
    THEN RETURN true; END IF;
  IF access_state <> 'active' THEN RAISE insufficient_privilege; END IF;
  INSERT INTO journal_cloud_private.removed_subscriber_versions(user_id,snapshot_id,created_at,ciphertext_bytes)
    SELECT r.user_id,r.snapshot_id,r.created_at,r.ciphertext_bytes
    FROM journal_cloud_private.snapshot_reservations r
    JOIN journal_cloud_private.verified_snapshot_objects v USING (user_id,snapshot_id)
    JOIN storage.objects o ON o.id=v.object_id AND o.bucket_id='journal-cloud-backups'
      AND o.name=p_owner::text || '/' || p_snapshot::text || '.bin' AND o.metadata->>'size'=r.ciphertext_bytes::text
    JOIN storage.buckets b ON b.id=o.bucket_id AND b.public IS FALSE
    WHERE r.user_id=p_owner AND r.snapshot_id=p_snapshot FOR UPDATE OF r;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Cascades only this version's upload and verification metadata. The charge
  -- stays allocated until Storage confirms removal. Download access ends here.
  DELETE FROM journal_cloud_private.snapshot_reservations WHERE user_id=p_owner AND snapshot_id=p_snapshot;
  RETURN true;
END;
$$;

CREATE FUNCTION public.journal_cloud_finish_subscriber_removal(p_owner uuid,p_snapshot uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE charge bigint;
BEGIN
  PERFORM FROM journal_cloud_private.quota_accounts WHERE user_id=p_owner FOR UPDATE;
  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id='journal-cloud-backups'
      AND name=p_owner::text || '/' || p_snapshot::text || '.bin') THEN RETURN false; END IF;
  UPDATE journal_cloud_private.removed_subscriber_versions SET released_at=clock_timestamp()
    WHERE user_id=p_owner AND snapshot_id=p_snapshot AND released_at IS NULL RETURNING ciphertext_bytes INTO charge;
  IF FOUND THEN
    UPDATE journal_cloud_private.quota_accounts SET allocated_bytes=allocated_bytes-charge
      WHERE user_id=p_owner AND allocated_bytes>=charge;
    IF NOT FOUND THEN RAISE EXCEPTION 'Backup accounting requires review'; END IF;
  END IF;
  RETURN EXISTS (SELECT FROM journal_cloud_private.removed_subscriber_versions WHERE user_id=p_owner AND snapshot_id=p_snapshot AND released_at IS NOT NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.journal_cloud_page_subscriber_backups(p_owner uuid, p_fingerprint bytea, p_challenge uuid, p_before uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $page$
DECLARE
  versions jsonb;
  cursor_time timestamptz;
BEGIN
  IF journal_cloud_private.subscriber_backup_access(p_owner) NOT IN ('active','recovery_only')
    THEN RAISE insufficient_privilege; END IF;
  UPDATE journal_cloud_private.upload_devices d
    SET history_challenge = NULL, history_challenge_expires_at = NULL
    FROM journal_cloud_private.vaults v
    WHERE d.user_id = p_owner AND v.user_id = d.user_id AND d.key_fingerprint = p_fingerprint
      AND d.revoked_at IS NULL AND d.history_challenge = p_challenge AND d.history_challenge_expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;

  IF p_before IS NOT NULL THEN
    SELECT r.created_at INTO STRICT cursor_time FROM (
      SELECT created_at FROM journal_cloud_private.snapshot_reservations WHERE user_id=p_owner AND snapshot_id=p_before
      UNION ALL SELECT created_at FROM journal_cloud_private.removed_subscriber_versions WHERE user_id=p_owner AND snapshot_id=p_before
    ) r;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('snapshotId', h.snapshot_id, 'createdAt', h.created_at,
      'bytes', h.ciphertext_bytes, 'removalPending', h.removal_pending) ORDER BY h.created_at DESC, h.snapshot_id DESC), '[]'::jsonb)
    INTO versions FROM (
      SELECT r.snapshot_id, r.created_at, r.ciphertext_bytes, false AS removal_pending
        FROM journal_cloud_private.verified_snapshot_objects v
        JOIN journal_cloud_private.snapshot_reservations r USING (user_id, snapshot_id)
        JOIN storage.objects o ON o.id = v.object_id AND o.bucket_id = 'journal-cloud-backups'
          AND o.name = v.user_id::text || '/' || v.snapshot_id::text || '.bin'
          AND o.metadata->>'size' = r.ciphertext_bytes::text
        JOIN storage.buckets b ON b.id = o.bucket_id AND b.public IS FALSE
        WHERE v.user_id = p_owner AND r.ciphertext_bytes > 0
          AND (p_before IS NULL OR (r.created_at, r.snapshot_id) < (cursor_time, p_before))
        UNION ALL
      SELECT d.snapshot_id, d.created_at, d.ciphertext_bytes, true
        FROM journal_cloud_private.removed_subscriber_versions d
        WHERE d.user_id=p_owner AND (d.released_at IS NULL OR EXISTS (
          SELECT FROM storage.objects o WHERE o.bucket_id='journal-cloud-backups'
          AND o.name=d.user_id::text || '/' || d.snapshot_id::text || '.bin'))
        AND (p_before IS NULL OR (d.created_at,d.snapshot_id)<(cursor_time,p_before))
      ORDER BY created_at DESC, snapshot_id DESC LIMIT 10
    ) h;
  RETURN versions;
END;
$page$;
REVOKE ALL ON FUNCTION public.journal_cloud_begin_subscriber_removal(uuid,bytea,uuid,uuid),
  public.journal_cloud_finish_subscriber_removal(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.journal_cloud_begin_subscriber_removal(uuid,bytea,uuid,uuid),
  public.journal_cloud_finish_subscriber_removal(uuid,uuid) TO service_role;
COMMIT;
