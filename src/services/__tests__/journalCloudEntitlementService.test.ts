import {readSubscriberRecoveryDeadline, readSubscriberStorageUsage, restoreJournalCloudServerAccess, toJournalCloudServerEntitlement} from '../journalCloudEntitlementService';

import {supabase} from '../supabaseClient';
jest.mock('../supabaseClient', () => ({
  supabase: {auth: {getSession: jest.fn(), getUser: jest.fn()}, functions: {invoke: jest.fn()}, from: jest.fn(), rpc: jest.fn()},
}));

describe('Journal Cloud server entitlement projection', () => {
  const now = new Date('2026-11-17T12:00:00.000Z');

  it('does not authorize a missing projection', () => {
    expect(toJournalCloudServerEntitlement(null, now)).toEqual({
      state: 'none',
      storageLimitBytes: 0,
      expiresAt: null,
      lastVerifiedAt: null,
      serverAuthorized: false,
    });
  });

  it('authorizes only a current production active projection', () => {
    expect(
      toJournalCloudServerEntitlement(
        {
          state: 'active',
          storage_limit_bytes: 5368709120,
          source_environment: 'PRODUCTION',
          expires_at: '2026-12-17T12:00:00.000Z',
          last_verified_at: '2026-11-17T11:59:00.000Z',
        },
        now,
      ),
    ).toMatchObject({state: 'active', serverAuthorized: true});
  });

  it('never authorizes sandbox, inactive, or expired projections', () => {
    const base = {
      state: 'active' as const,
      storage_limit_bytes: 5368709120,
      source_environment: 'PRODUCTION' as const,
      expires_at: '2026-12-17T12:00:00.000Z',
      last_verified_at: '2026-11-17T11:59:00.000Z',
    };

    expect(
      toJournalCloudServerEntitlement(
        {...base, source_environment: 'SANDBOX'},
        now,
      ).serverAuthorized,
    ).toBe(false);
    expect(
      toJournalCloudServerEntitlement({...base, state: 'inactive'}, now)
        .serverAuthorized,
    ).toBe(false);
    expect(
      toJournalCloudServerEntitlement(
        {...base, expires_at: '2026-11-17T11:59:59.000Z'},
        now,
      ).serverAuthorized,
    ).toBe(false);
  });
});


describe('restoring server access', () => {
  const cloud = supabase as unknown as {
    auth: {getSession: jest.Mock; getUser: jest.Mock}; functions: {invoke: jest.Mock}; from: jest.Mock; rpc: jest.Mock;
  };
  beforeEach(() => {
    jest.resetAllMocks();
    cloud.auth.getSession.mockResolvedValue({data: {session: {access_token: 'test-session', user: {id: 'owner'}}}});
    cloud.auth.getUser.mockResolvedValue({data: {user: {id: 'owner'}}});
  });
  it('reads allocated storage using the signed-in account token', async () => {
    const setHeader = jest.fn().mockResolvedValue({data: {allocated_bytes: 45, limit_bytes: 5368709120}});
    cloud.rpc.mockReturnValue({setHeader});
    await expect(readSubscriberStorageUsage('owner')).resolves.toEqual({allocated: 45, limit: 5368709120});
    expect(cloud.rpc).toHaveBeenCalledWith('journal_cloud_subscriber_storage_usage');
    expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer test-session');
  });

  it('uses the caller’s session to read the recovery deadline supplied by the server', async () => {
    const date = '2027-03-12T12:00:00+00:00';
    const setHeader = jest.fn().mockResolvedValue({data: date});
    cloud.rpc.mockReturnValue({setHeader});
    expect(await readSubscriberRecoveryDeadline('owner')).toEqual(new Date(date));
    expect(cloud.rpc).toHaveBeenCalledWith('journal_cloud_subscriber_recovery_deadline');
    expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer test-session');
    setHeader.mockResolvedValueOnce({data: null});
    expect(await readSubscriberRecoveryDeadline('owner')).toBeNull();
  });

  it('discards a quota request for a previous account', async () => {
    await expect(readSubscriberStorageUsage('previous')).rejects.toThrow('Journal account changed');
    expect(cloud.rpc).not.toHaveBeenCalled();
  });

  it.each([null, {allocated_bytes: -1, limit_bytes: 10}, {allocated_bytes: 0, limit_bytes: null}])(
    'keeps missing or invalid quota figures unavailable', async data => {
      cloud.rpc.mockReturnValue({setHeader: jest.fn().mockResolvedValue({data})});
      await expect(readSubscriberStorageUsage('owner')).rejects.toThrow('storage usage unavailable');
    },
  );

  it.each([
    ['existing_records', 'inactive', 'inactive'],
    ['recovered', 'active', 'active'],
    ['existing_records', 'recovery_only', 'recovery_only'],
  ])('uses the server eligibility result after %s', async (status, allowed, expected) => {
    cloud.functions.invoke.mockResolvedValue({data: {status}});
    const setHeader = jest.fn().mockResolvedValue({data: allowed});
    cloud.rpc.mockReturnValue({setHeader});
    expect(await restoreJournalCloudServerAccess('owner')).toBe(expected);
    expect(cloud.rpc).toHaveBeenCalledWith('journal_cloud_subscriber_backup_access');
    expect(setHeader).toHaveBeenCalledWith('Authorization', 'Bearer test-session');
    expect(cloud.from).not.toHaveBeenCalled();
    expect(cloud.functions.invoke).toHaveBeenCalledWith('journal-cloud-restore-first-purchase', {
      headers: {Authorization: 'Bearer test-session'},
    });
  });
  it.each([{data: null}, {data: true}, {data: false, error: new Error('offline')}])(
    'leaves the decision unresolved when the server check fails', async response => {
      cloud.functions.invoke.mockResolvedValue({data: {status: 'existing_records'}});
      cloud.rpc.mockReturnValue({setHeader: jest.fn().mockResolvedValue(response)});
      await expect(restoreJournalCloudServerAccess('owner')).rejects.toThrow();
    },
  );
  it('stops a restore before sending a request under a different session', async () => {
    await expect(restoreJournalCloudServerAccess('other')).rejects.toThrow('account changed');
    expect(cloud.functions.invoke).not.toHaveBeenCalled();
  });
  it('stops before reading a grant when the owner switches during verification', async () => {
    cloud.functions.invoke.mockResolvedValue({data: {status: 'recovered'}});
    cloud.auth.getSession
      .mockResolvedValueOnce({data: {session: {access_token: 'test-session', user: {id: 'owner'}}}})
      .mockResolvedValueOnce({data: {session: {access_token: 'other-session', user: {id: 'other'}}}});
    await expect(restoreJournalCloudServerAccess('owner')).rejects.toThrow('account changed');
    expect(cloud.rpc).not.toHaveBeenCalled();
  });
});
