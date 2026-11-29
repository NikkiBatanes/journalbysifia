export const journalUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type RecoveryWrapper = {vaultId: string; wrapped: string; fingerprint: string};

export function validRecoveryWrapper(value: unknown): value is RecoveryWrapper {
  if (!value || typeof value !== 'object') return false;
  const w = value as Partial<RecoveryWrapper>;
  return typeof w.vaultId === 'string' && journalUuid.test(w.vaultId)
    && typeof w.wrapped === 'string' && /^01[0-9a-f]{144}$/.test(w.wrapped)
    && typeof w.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(w.fingerprint);
}
