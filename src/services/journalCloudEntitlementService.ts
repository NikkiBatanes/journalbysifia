import {supabase} from './supabaseClient';

export type JournalCloudServerState = 'none' | 'active' | 'inactive';

export interface JournalCloudServerEntitlement {
  state: JournalCloudServerState;
  storageLimitBytes: number;
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  serverAuthorized: boolean;
}

interface JournalCloudEntitlementRow {
  state: 'active' | 'inactive';
  storage_limit_bytes: number;
  source_environment: 'PRODUCTION' | 'SANDBOX';
  expires_at: string | null;
  last_verified_at: string;
}

const noEntitlement = (): JournalCloudServerEntitlement => ({
  state: 'none',
  storageLimitBytes: 0,
  expiresAt: null,
  lastVerifiedAt: null,
  serverAuthorized: false,
});

export const toJournalCloudServerEntitlement = (
  row: JournalCloudEntitlementRow | null,
  now = new Date(),
): JournalCloudServerEntitlement => {
  if (!row) {
    return noEntitlement();
  }

  const expirationIsCurrent = row.expires_at
    ? Number.isFinite(Date.parse(row.expires_at)) &&
      Date.parse(row.expires_at) > now.getTime()
    : true;
  const active =
    row.state === 'active' &&
    row.source_environment === 'PRODUCTION' &&
    expirationIsCurrent;

  return {
    state: active ? 'active' : 'inactive',
    storageLimitBytes: row.storage_limit_bytes,
    expiresAt: row.expires_at,
    lastVerifiedAt: row.last_verified_at,
    serverAuthorized: active,
  };
};

/**
 * Reads only the signed-in owner's server projection. RLS is the primary
 * boundary; deriving the UUID from Supabase Auth avoids accepting a target
 * account identifier from mobile UI code.
 */
export const getJournalCloudServerEntitlement =
  async (expectedOwner?: string): Promise<JournalCloudServerEntitlement> => {
    const {
      data: {user},
      error: userError,
    } = await supabase.auth.getUser();

    if (userError) {
      throw userError;
    }
    if (expectedOwner && user?.id !== expectedOwner) {
      throw new Error('Journal account changed');
    }
    if (!user) {
      return noEntitlement();
    }

    const {data, error} = await supabase
      .from('journal_cloud_entitlements')
      .select(
        'state,storage_limit_bytes,source_environment,expires_at,last_verified_at',
      )
      .eq('user_id', user.id)
      .maybeSingle();

    if (error) {
      throw error;
    }

    return toJournalCloudServerEntitlement(
      (data as JournalCloudEntitlementRow | null) ?? null,
    );
  };

export async function restoreJournalCloudServerAccess(owner: string): Promise<'active' | 'inactive' | 'recovery_only' | 'retry_later'> {
  const {data: {session}, error: sessionError} = await supabase.auth.getSession();
  if (sessionError || !session || session.user.id !== owner) throw new Error('Journal account changed');
  const {data, error} = await supabase.functions.invoke('journal-cloud-restore-first-purchase', {
    headers: {Authorization: 'Bearer ' + session.access_token},
  });
  if (error) throw error;
  if (data?.status === 'retry_later') return 'retry_later';
  if (data?.status === 'no_active_subscription') return 'inactive';
  if (data?.status !== 'recovered' && data?.status !== 'existing_records') {
    throw new Error('Journal Cloud verification unavailable');
  }
  return readJournalCloudBackupAccess(owner);
}

async function getAccountToken(owner: string): Promise<string> {
  const {data, error} = await supabase.auth.getSession();
  if (error || !data.session || data.session.user.id !== owner) throw new Error('Journal account changed');
  return data.session.access_token;
}

export async function readJournalCloudBackupAccess(owner: string): Promise<'active' | 'inactive' | 'recovery_only'> {
  // Pin the final check to the same account even if sign-in changes mid-request.
  // The database checks production billing evidence and the recovery deadline.
  const token = await getAccountToken(owner);
  const eligibility = await supabase.rpc('journal_cloud_subscriber_backup_access')
    .setHeader('Authorization', 'Bearer ' + token);
  if (eligibility.error) throw eligibility.error;
  const status = eligibility.data;
  if (status === 'active' || status === 'inactive' || status === 'recovery_only') return status;
  throw new Error('Journal Cloud verification unavailable');
}

export async function readSubscriberStorageUsage(owner: string) {
  const token = await getAccountToken(owner);
  const {data, error} = await supabase.rpc('journal_cloud_subscriber_storage_usage')
    .setHeader('Authorization', 'Bearer ' + token);
  if (error) throw error;
  if (!data || !Number.isSafeInteger(data.allocated_bytes) || data.allocated_bytes < 0 ||
      !Number.isSafeInteger(data.limit_bytes) || data.limit_bytes <= 0) {
    throw new Error('Journal Cloud storage usage unavailable');
  }
  return {allocated: Number(data.allocated_bytes), limit: Number(data.limit_bytes)};
}

export async function readSubscriberRecoveryDeadline(owner: string): Promise<Date | null> {
  const token = await getAccountToken(owner);
  const {data, error} = await supabase.rpc('journal_cloud_subscriber_recovery_deadline')
    .setHeader('Authorization', 'Bearer ' + token);
  if (error) throw error;
  if (data === null) return null;
  if (typeof data !== 'string' || !Number.isFinite(Date.parse(data))) {
    throw new Error('Journal Cloud recovery deadline unavailable');
  }
  return new Date(data);
}
