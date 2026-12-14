// The trusted caller supplies the authenticated user's ID and a stable deployment
// audience. The database checks enrollment and consumes the signed challenge.
export type SnapshotProof = {
  challengeId: string;
  snapshotId: string;
  ciphertextBytes: number;
  manifestSha256: string;
  publicKeyHex: string;
  signatureHex: string;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hex = /^[0-9a-f]+$/;

function decodeHex(value: string, length: number) {
  if (typeof value !== 'string' || value.length !== length * 2 || !hex.test(value)) {
    throw new Error('Invalid proof encoding');
  }
  return Uint8Array.from(value.match(/../g)!, pair => parseInt(pair, 16));
}

export type SnapshotOperation = 'journal-cloud/prepare-snapshot/v1' | 'journal-cloud/upload-practice/v1' | 'journal-cloud/subscriber-upload/v1';
export async function verifySnapshotProof(ownerId: string, audience: string, proof: SnapshotProof,
  operation: SnapshotOperation = 'journal-cloud/prepare-snapshot/v1') {
  if (!uuid.test(ownerId) || !/^[a-z0-9-]{1,100}$/.test(audience)
    || typeof proof?.challengeId !== 'string' || !uuid.test(proof.challengeId)
    || typeof proof.snapshotId !== 'string' || !uuid.test(proof.snapshotId)
    || !Number.isSafeInteger(proof.ciphertextBytes) || proof.ciphertextBytes < 1) {
    throw new Error('Invalid snapshot request');
  }
  const { challengeId, snapshotId, ciphertextBytes, manifestSha256 } = proof;
  decodeHex(manifestSha256, 32);
  const message = JSON.stringify([operation, audience, ownerId, challengeId, snapshotId, ciphertextBytes, manifestSha256]);
  const fingerprint = await verifyDeviceMessage(proof, message);
  return { ownerId, challengeId, snapshotId, ciphertextBytes, manifestSha256, fingerprint };
}

type DeviceSignature = Pick<SnapshotProof, 'publicKeyHex' | 'signatureHex'>;

async function verifyDeviceMessage(proof: DeviceSignature, message: string) {
  const rawKey = decodeHex(proof.publicKeyHex, 65);
  const signature = decodeHex(proof.signatureHex, 64);
  if (rawKey[0] !== 4) throw new Error('Expected uncompressed P-256 public key');
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, new TextEncoder().encode(message));
  if (!valid) throw new Error('Invalid device signature');
  const digest = await crypto.subtle.digest('SHA-256', rawKey);
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return fingerprint;
}

export async function verifyPracticeDownload(ownerId: string, audience: string,
  proof: DeviceSignature & Pick<SnapshotProof, 'challengeId' | 'snapshotId'>) {
  if (!uuid.test(ownerId) || !/^[a-z0-9-]{1,100}$/.test(audience) ||
      typeof proof?.challengeId !== 'string' || !uuid.test(proof.challengeId) ||
      typeof proof.snapshotId !== 'string' || (proof.snapshotId !== 'latest' && proof.snapshotId !== 'versions' && !uuid.test(proof.snapshotId))) {
    throw new Error('Invalid practice download request');
  }
  const { challengeId, snapshotId } = proof;
  const message = JSON.stringify(['journal-cloud/download-practice/v1', audience, ownerId, challengeId, snapshotId]);
  const fingerprint = await verifyDeviceMessage(proof, message);
  return { ownerId, challengeId, snapshotId, fingerprint };
}

// Both installations sign the same ordered key pair. Their positions distinguish
// the existing authorizing key from the key requesting admission.
export async function verifyPracticeEnrollment(ownerId: string, audience: string,
  proof: { challengeId: string; approver: DeviceSignature; candidate: DeviceSignature }) {
  if (!uuid.test(ownerId) || !/^[a-z0-9-]{1,100}$/.test(audience) ||
      typeof proof?.challengeId !== 'string' || !uuid.test(proof.challengeId) ||
      !proof.approver || !proof.candidate || proof.approver.publicKeyHex === proof.candidate.publicKeyHex) {
    throw new Error('Invalid device enrollment');
  }
  const message = JSON.stringify(['journal-cloud/enroll-practice/v1', audience, ownerId, proof.challengeId,
    proof.approver.publicKeyHex, proof.candidate.publicKeyHex]);
  const [approver, candidate] = await Promise.all([
    verifyDeviceMessage(proof.approver, message), verifyDeviceMessage(proof.candidate, message),
  ]);
  return {approver, candidate, challenge: proof.challengeId};
}

type RecoveryWrapper = {vaultId: string; wrapped: string; fingerprint: string};

export function isPracticeRecoveryWrapper(value: unknown): value is RecoveryWrapper {
  if (!value || typeof value !== 'object') return false;
  const fields = value as Partial<RecoveryWrapper>;
  return Object.keys(fields).length === 3 && typeof fields.vaultId === 'string' && uuid.test(fields.vaultId)
    && typeof fields.wrapped === 'string' && /^01[0-9a-f]{144}$/.test(fields.wrapped)
    && typeof fields.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(fields.fingerprint);
}

export async function verifyPracticeRecovery(ownerId: string, audience: string,
  proof: DeviceSignature & {action: 'save' | 'read'; challengeId: string; wrapper?: RecoveryWrapper}) {
  if (!uuid.test(ownerId) || !/^[a-z0-9-]{1,100}$/.test(audience) || !proof ||
      typeof proof.challengeId !== 'string' || !uuid.test(proof.challengeId) ||
      (proof.action !== 'save' && proof.action !== 'read')) throw new Error('Invalid recovery request');
  const message = ['journal-cloud/vault-recovery/v1', audience, ownerId, proof.challengeId, proof.action];
  if (proof.action === 'save') {
    if (!isPracticeRecoveryWrapper(proof.wrapper)) throw new Error('Invalid recovery wrapper');
    message.push(proof.wrapper.vaultId, proof.wrapper.wrapped, proof.wrapper.fingerprint);
  } else if ('wrapper' in proof) throw new Error('Unexpected recovery wrapper');
  if (Object.keys(proof).length !== (proof.action === 'save' ? 5 : 4)) throw new Error('Unexpected recovery fields');
  const device = await verifyDeviceMessage(proof, JSON.stringify(message));
  return {action: proof.action, challenge: proof.challengeId, device, wrapper: proof.wrapper};
}

export async function candidateFingerprint(publicKeyHex: string) {
  const raw = decodeHex(publicKeyHex, 65);
  if (raw[0] !== 4) throw new Error('Invalid candidate key');
  await crypto.subtle.importKey('raw', raw, {name: 'ECDSA', namedCurve: 'P-256'}, false, ['verify']);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  return '\\x' + Array.from(digest, b => b.toString(16).padStart(2,'0')).join('');
}

export async function subscriberHistoryRequest(owner: string, audience: string, value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('Invalid history request');
  const request = value as Record<string, unknown>;
  const {action, publicKeyHex, challengeId, signatureHex} = request;
  if (typeof publicKeyHex !== 'string') throw new Error('Missing device key');
  if (action === 'begin' && Object.keys(request).length === 2) {
    return {rpc: 'journal_cloud_begin_subscriber_history', params: {
      p_owner: owner, p_fingerprint: await candidateFingerprint(publicKeyHex),
    }};
  }
  if ((action === 'download' || action === 'delete') && Object.keys(request).length === 5) {
    const snapshot = request.snapshotId;
    if (typeof snapshot !== 'string' || !uuid.test(snapshot) || typeof challengeId !== 'string' ||
        !uuid.test(challengeId) || typeof signatureHex !== 'string') throw new Error('Invalid download proof');
    const message = JSON.stringify([`journal-cloud/subscriber-${action}/v1`, audience, owner, challengeId, snapshot]);
    const fingerprint = await verifyDeviceMessage({publicKeyHex, signatureHex}, message);
    return {rpc: action === 'delete' ? 'journal_cloud_begin_subscriber_removal' : 'journal_cloud_authorize_subscriber_download', params: {
      p_owner: owner, p_fingerprint: '\\x' + fingerprint, p_challenge: challengeId, p_snapshot: snapshot,
    }};
  }
  const before = request.beforeSnapshot;
  if (before !== undefined && (typeof before !== 'string' || !uuid.test(before))) throw new Error('Invalid history cursor');
  if (action !== 'list' || Object.keys(request).length !== (before === undefined ? 4 : 5) || typeof challengeId !== 'string' ||
      !uuid.test(challengeId) || typeof signatureHex !== 'string') throw new Error('Invalid history proof');
  const message = JSON.stringify(['journal-cloud/subscriber-history/v1', audience, owner, challengeId]);
  const fingerprint = await verifyDeviceMessage({publicKeyHex, signatureHex}, message);
  return {rpc: before === undefined ? 'journal_cloud_list_subscriber_backups' : 'journal_cloud_page_subscriber_backups', params: {
    ...(before === undefined ? {} : {p_before: before}),
    p_owner: owner, p_fingerprint: '\\x' + fingerprint, p_challenge: challengeId,
  }};
}

export async function replacementDeviceParams(owner: string, audience: string, value: unknown,
  mode: 'practice-replacement' | 'subscriber-replacement') {
  if (!value || typeof value !== 'object' || !uuid.test(owner) || !/^[a-z0-9-]{1,100}$/.test(audience))
    throw new Error('Invalid replacement request');
  const proof = value as Record<string, unknown>;
  const {publicKeyHex, challengeId, vaultId, verifierHex, recoverySignatureHex, signatureHex} = proof;
  if (typeof publicKeyHex !== 'string') throw new Error('Missing candidate key');
  if (proof.action === 'challenge' && Object.keys(proof).length === 2) {
    return {p_owner: owner, p_candidate: await candidateFingerprint(publicKeyHex),
      p_challenge: null, p_vault: null, p_verifier: null};
  }
  if (proof.action !== 'enroll' || Object.keys(proof).length !== 7 ||
      typeof challengeId !== 'string' || !uuid.test(challengeId) || typeof vaultId !== 'string' || !uuid.test(vaultId) ||
      typeof verifierHex !== 'string' || typeof recoverySignatureHex !== 'string' || typeof signatureHex !== 'string')
    throw new Error('Incomplete replacement proof');
  const operation = mode === 'subscriber-replacement' ? 'journal-cloud/subscriber-replacement/v1' : 'journal-cloud/lost-device/v1';
  const message = JSON.stringify([operation, audience, owner, challengeId, vaultId, publicKeyHex]);
  const candidate = await verifyDeviceMessage({publicKeyHex, signatureHex}, message);
  const verifier = await crypto.subtle.importKey('raw', decodeHex(verifierHex,32), 'Ed25519', false, ['verify']);
  if (!await crypto.subtle.verify('Ed25519', verifier, decodeHex(recoverySignatureHex,64), new TextEncoder().encode(message)))
    throw new Error('Recovery signature mismatch');
  // SQL compares this verified public key with the pinned key inside the enrollment transaction.
  return {p_owner: owner, p_candidate: '\\x' + candidate, p_challenge: challengeId, p_vault: vaultId, p_verifier: '\\x' + verifierHex};
}

export async function firstDeviceRegistration(owner: string, audience: string, value: unknown,
  mode: 'first-device' | 'subscriber-device' = 'first-device') {
  if (!value || typeof value !== 'object' || !uuid.test(owner) || !/^[a-z0-9-]{1,100}$/.test(audience))
    throw new Error('Invalid first device request');
  const proof = value as Record<string, unknown>;
  const {publicKeyHex, challengeId, verifierHex, signatureHex, recoverySignatureHex, wrapper} = proof;
  if (typeof publicKeyHex !== 'string') throw new Error('Missing device key');
  if (proof.action === 'challenge' && Object.keys(proof).length === 2)
    return {rpc: mode === 'subscriber-device' ? 'journal_cloud_begin_subscriber_device' : 'journal_cloud_begin_first_device', params: {p_owner: owner, p_candidate: await candidateFingerprint(publicKeyHex)}};
  if (proof.action !== 'confirm' || Object.keys(proof).length !== 7 ||
      typeof challengeId !== 'string' || !uuid.test(challengeId) || !isPracticeRecoveryWrapper(wrapper) ||
      typeof verifierHex !== 'string' || typeof signatureHex !== 'string' || typeof recoverySignatureHex !== 'string')
    throw new Error('Incomplete first device confirmation');

  // Keep the signed message within both mobile signers' 512-byte limit. The
  // ordered commitment binds all key material, including both signing identities.
  const material = JSON.stringify([publicKeyHex, wrapper.wrapped, wrapper.fingerprint, verifierHex]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material)));
  const commitment = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const message = JSON.stringify(['journal-cloud/' + mode + '/v1', audience, owner, challengeId, wrapper.vaultId, commitment]);
  const candidate = await verifyDeviceMessage({publicKeyHex, signatureHex}, message);
  const recoveryKey = await crypto.subtle.importKey('raw', decodeHex(verifierHex, 32), 'Ed25519', false, ['verify']);
  if (!await crypto.subtle.verify('Ed25519', recoveryKey, decodeHex(recoverySignatureHex, 64), new TextEncoder().encode(message)))
    throw new Error('Recovery confirmation failed');
  return {rpc: mode === 'subscriber-device' ? 'journal_cloud_confirm_subscriber_device' : 'journal_cloud_confirm_first_device', params: {
    p_owner: owner, p_candidate: '\\x' + candidate, p_challenge: challengeId, p_vault: wrapper.vaultId,
    p_wrapped: '\\x' + wrapper.wrapped, p_digest: '\\x' + wrapper.fingerprint, p_verifier: '\\x' + verifierHex,
  }};
}
