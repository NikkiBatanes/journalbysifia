import { candidateFingerprint, subscriberHistoryRequest, firstDeviceRegistration, replacementDeviceParams, verifySnapshotProof, verifyPracticeDownload, verifyPracticeEnrollment, verifyPracticeRecovery, isPracticeRecoveryWrapper } from './journalSnapshotProof.ts';

type ServerConfig = { url: string; anonKey: string; serviceRoleKey: string; audience: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const proofLimit = 4096;
const practiceLimit = 16384; // Existing JSON clients
const binaryFileLimit = 2 * 1024 * 1024;

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function boundedBody(request: Request | Response, maxBytes: number) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing request');
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > maxBytes - length) {
        await reader.cancel();
        throw new RangeError('Request too large');
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return bytes.subarray(0, length);
}

// Storage creates immutable objects here. After a duplicate or lost response,
// a fresh signed retry succeeds only if the bytes already stored match.
async function storeVerifiedFile(config: ServerConfig, send: typeof fetch,
  proof: Awaited<ReturnType<typeof verifySnapshotProof>>, bytes: Uint8Array, subscriber: boolean) {
  const { ownerId: owner, snapshotId: snapshot, manifestSha256: digest } = proof;
  const bucket = subscriber ? 'journal-cloud-backups' : 'journal-cloud-signed-practice';
  const path = bucket + '/' + owner + '/' + snapshot + '.bin';
  const headers = { apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey };
  const write = await send(new URL('/storage/v1/object/' + path, config.url), {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream', 'x-upsert': 'false' },
    body: new Uint8Array(bytes).buffer, redirect: 'error',
  });
  await write.body?.cancel();
  const stored = await readStoredFile(config, send, path, bytes.length);
  if (stored.length !== bytes.length || stored.some((byte, i) => byte !== bytes[i])) {
    return reply(409, { error: 'Stored backup file differs' });
  }
  const rpc = subscriber ? 'journal_cloud_confirm_subscriber_upload' : 'journal_cloud_confirm_practice_upload';
  const confirmation = await send(new URL('/rest/v1/rpc/' + rpc, config.url), {
    method: 'POST', redirect: 'error', headers: {...headers, 'Content-Type': 'application/json'},
    body: JSON.stringify({p_owner: owner, p_snapshot: snapshot, p_verified_bytes: stored.length, p_verified_sha256: '\\x' + digest,
      ...(subscriber ? {p_fingerprint: '\\x' + proof.fingerprint} : {})}),
  });
  const result = await confirmation.json();
  if (subscriber && !confirmation.ok) {
    if (result?.code === '42501') return reply(403, {error: 'Backup access unavailable'});
    if (result?.code === '22023') return reply(409, {error: 'Stored backup could not be verified'});
  }
  if (!confirmation.ok || result !== snapshot) {
    return reply(503, {error: 'Upload confirmation unavailable. Retry the same backup.'});
  }
  return reply(200, { snapshotId: snapshot, status: 'stored', verifiedBytes: bytes.length });
}

async function readStoredFile(config: ServerConfig, send: typeof fetch, path: string, expectedBytes: number) {
  const headers = { apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey };
  const read = await send(new URL('/storage/v1/object/authenticated/' + path, config.url), {
    headers, redirect: 'error', cache: 'no-store',
  });
  if (!read.ok) throw new Error('Stored file unavailable');
  return boundedBody(read, expectedBytes);
}

async function downloadPracticeFile(config: ServerConfig, send: typeof fetch,
  verified: Awaited<ReturnType<typeof verifyPracticeDownload>>, binary: boolean, firstDeviceTester: boolean, expiredRead: boolean, savedNoteTester: boolean) {
  const limit = binary ? binaryFileLimit : practiceLimit;
  const latest = verified.snapshotId === 'latest';
  const list = verified.snapshotId === 'versions';
  if ((firstDeviceTester || savedNoteTester) && latest) return reply(403, {error: 'Select the first-phone practice backup'});
  let rpc: string;
  if (expiredRead && !firstDeviceTester) return reply(403, {error: 'First-phone practice account required'});
  if (savedNoteTester) rpc = 'journal_cloud_saved_note_device_operation';
  else if (expiredRead) rpc = 'journal_cloud_authorize_expired_restore';
  else if (list) rpc = firstDeviceTester ? 'journal_cloud_list_first_phone_backups' : 'journal_cloud_list_practice_backups';
  else if (firstDeviceTester) rpc = 'journal_cloud_authorize_first_phone_download';
  else rpc = latest ? 'journal_cloud_authorize_latest_practice_download' : 'journal_cloud_authorize_practice_download';
  const params = savedNoteTester ? {
    p_owner: verified.ownerId, p_device: '\\x' + verified.fingerprint, p_challenge: verified.challengeId,
    p_operation: list ? 'versions' : 'download', ...(list ? {} : {p_snapshot: verified.snapshotId}),
  } : {
    p_owner: verified.ownerId, p_fingerprint: '\\x' + verified.fingerprint, p_challenge: verified.challengeId,
    ...(latest || list ? {} : {p_snapshot: verified.snapshotId}),
  };
  const authorization = await send(new URL('/rest/v1/rpc/' + rpc, config.url), {
    method: 'POST', redirect: 'error',
    headers: { apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const metadata = await authorization.json();
  if (!authorization.ok && metadata?.code === '42501') return reply(403, { error: 'Practice download unavailable' });
  if (list) {
    if (!authorization.ok || !Array.isArray(metadata) || metadata.length > 10 ||
        !metadata.every(v => typeof v?.snapshotId === 'string' && uuid.test(v.snapshotId) &&
          typeof v.createdAt === 'string' && Number.isFinite(Date.parse(v.createdAt)) &&
          Number.isSafeInteger(v.bytes) && v.bytes >= 1 && v.bytes <= binaryFileLimit)) {
      return reply(503, {error: 'Backup history unavailable'});
    }
    return reply(200, {versions: metadata.map(({snapshotId, createdAt, bytes}) => ({snapshotId, createdAt, bytes}))});
  }
  if (!authorization.ok || !Number.isSafeInteger(metadata?.bytes) || metadata.bytes < 1 || metadata.bytes > limit ||
      typeof metadata.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(metadata.sha256)) {
    return reply(503, { error: 'Practice file metadata unavailable' });
  }
  const snapshotId = latest ? metadata.snapshotId : verified.snapshotId;
  if (typeof snapshotId !== 'string' || !uuid.test(snapshotId)) return reply(503, {error: 'Invalid stored snapshot ID'});
  const path = 'journal-cloud-signed-practice/' + verified.ownerId + '/' + snapshotId + '.bin';
  const bytes = await readStoredFile(config, send, path, metadata.bytes);
  if (bytes.length !== metadata.bytes || await sha256Hex(bytes) !== metadata.sha256) {
    return reply(409, { error: 'Stored practice file differs' });
  }
  if (binary) return new Response(bytes, { headers: {
    'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
    'X-Journal-Snapshot-Id': snapshotId, 'X-Journal-SHA256': metadata.sha256,
  } });
  return reply(200, { snapshotId, ciphertext: btoa(String.fromCharCode(...bytes)),
    sha256: metadata.sha256, verifiedBytes: bytes.length });
}

async function sha256Hex(bytes: Uint8Array) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

async function checkedPracticeBytes(value: unknown, expected: number, digest: string) {
  if (typeof value !== 'string' || expected > practiceLimit || value.length !== 4 * Math.ceil(expected / 3)) {
    throw new Error('Invalid practice file size');
  }
  const binary = atob(value);
  if (binary.length !== expected || btoa(binary) !== value) throw new Error('Invalid practice file encoding');
  const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  if (await sha256Hex(bytes) !== digest) throw new Error('Digest mismatch');
  return bytes;
}

export async function handleJournalCloudPrepare(request: Request, config: ServerConfig, send = fetch,
  mode: 'prepare' | 'practice-upload' | 'practice-download' | 'practice-enroll' | 'practice-recovery' | 'practice-replacement' | 'subscriber-replacement' | 'first-device' | 'subscriber-device' | 'subscriber-history' | 'subscriber-upload' = 'prepare') {
  const subscriberUpload = mode === 'subscriber-upload';
  const upload = subscriberUpload || mode === 'practice-upload';
  const binaryUpload = upload && request.headers.get('Content-Type') === 'application/octet-stream';
  const maxBytes = binaryUpload ? binaryFileLimit : mode === 'practice-upload' ? proofLimit + 4 * Math.ceil(practiceLimit / 3) : proofLimit;
  if (request.method !== 'POST') return reply(405, { error: 'POST required' });
  if (!config.url || !config.anonKey || !config.serviceRoleKey || !/^[a-z0-9-]{1,100}$/.test(config.audience)) {
    return reply(503, { error: 'Backup service unavailable' });
  }
  const token = request.headers.get('Authorization');
  if (!token || !/^Bearer [^\s,]+$/i.test(token)) return reply(401, { error: 'Sign in required' });
  if (Number(request.headers.get('Content-Length')) > maxBytes) return reply(413, { error: 'Request too large' });

  let proof;
  try {
    if (binaryUpload) {
      const header = request.headers.get('X-Journal-Proof');
      if (!header || header.length > proofLimit) return reply(400, {error: 'Invalid backup proof'});
      proof = JSON.parse(header);
    } else {
      proof = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await boundedBody(request, maxBytes)));
    }
  } catch (error) {
    return reply(error instanceof RangeError ? 413 : 400, { error: 'Invalid backup request' });
  }
  try {
    const auth = await send(new URL('/auth/v1/user', config.url), {
      headers: { apikey: config.anonKey, Authorization: token }, redirect: 'error',
    });
    if (auth.status === 401 || auth.status === 403) return reply(401, { error: 'Sign in required' });
    if (!auth.ok) return reply(503, { error: 'Account verification unavailable' });
    const user = await auth.json();
    if (typeof user?.id !== 'string' || !uuid.test(user.id) || user.is_anonymous === true) {
      return reply(403, { error: 'Journal account required' });
    }

    if (subscriberUpload && !binaryUpload) {
      if (proof?.action !== 'begin' || typeof proof.publicKeyHex !== 'string' || Object.keys(proof).length !== 2)
        return reply(400, {error: 'Expected an upload challenge request or a signed binary backup'});
      let fingerprint;
      try {
        fingerprint = await candidateFingerprint(proof.publicKeyHex);
      } catch {
        return reply(400, {error: 'Invalid device key'});
      }
      const result = await send(new URL('/rest/v1/rpc/journal_cloud_begin_subscriber_upload', config.url), {
        method: 'POST', redirect: 'error',
        headers: {apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey, 'Content-Type': 'application/json'},
        body: JSON.stringify({p_owner: user.id, p_fingerprint: fingerprint}),
      });
      const data = await result.json();
      if (!result.ok && data?.code === '42501') return reply(403, {error: 'Backup access unavailable'});
      if (!result.ok || typeof data !== 'string' || !uuid.test(data)) return reply(503, {error: 'Challenge unavailable'});
      return reply(200, {challengeId: data});
    }
    if (mode === 'subscriber-history') {
      let operation;
      try {
        operation = await subscriberHistoryRequest(user.id, config.audience, proof);
      } catch {
        return reply(403, {error: 'Device proof unavailable'});
      }
      const result = await send(new URL('/rest/v1/rpc/' + operation.rpc, config.url), {
        method: 'POST', redirect: 'error',
        headers: {apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey, 'Content-Type': 'application/json'},
        body: JSON.stringify(operation.params),
      });
      const data = await result.json();
      if (!result.ok) return reply(data?.code === '42501' ? 403 : 503, {error: 'Backup history unavailable'});
      if (operation.rpc === 'journal_cloud_begin_subscriber_history') {
        return typeof data === 'string' && uuid.test(data) ? reply(200, {challengeId: data}) : reply(503, {error: 'Challenge unavailable'});
      }
      if (operation.rpc === 'journal_cloud_authorize_subscriber_download') {
        if (data === null) return reply(404, {error: 'Backup unavailable'});
        if (!Number.isSafeInteger(data?.bytes) || data.bytes < 1 || data.bytes > binaryFileLimit ||
            typeof data.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(data.sha256)) {
          return reply(503, {error: 'Invalid backup metadata'});
        }
        const snapshotId = operation.params.p_snapshot!;
        const path = 'journal-cloud-backups/' + user.id + '/' + snapshotId + '.bin';
        const bytes = await readStoredFile(config, send, path, data.bytes);
        if (bytes.length !== data.bytes || await sha256Hex(bytes) !== data.sha256)
          return reply(409, {error: 'Stored backup could not be verified'});
        return new Response(bytes, {headers: {
          'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
          'X-Journal-Snapshot-Id': snapshotId, 'X-Journal-SHA256': data.sha256,
        }});
      }
      if (!Array.isArray(data) || data.length > 10 || !data.every(row =>
        typeof row?.snapshotId === 'string' && uuid.test(row.snapshotId) && typeof row.createdAt === 'string' &&
        Number.isFinite(Date.parse(row.createdAt)) && Number.isSafeInteger(row.bytes) && row.bytes > 0)) {
        return reply(503, {error: 'Invalid backup history'});
      }
      return reply(200, {versions: data.map(({snapshotId, createdAt, bytes}) => ({snapshotId, createdAt, bytes}))});
    }

    const firstDeviceTester = ['journal-first-device-qa-26@example.org', 'journal-first-android-qa-31@example.org'].includes(user.email) && Boolean(user.email_confirmed_at);
    const savedNoteTester = user.id === 'cec56f15-6a72-428a-bf78-a7ac123b701b'
        && user.email === 'journal-note-pair-qa-55@example.org' && Boolean(user.email_confirmed_at);
    if (mode === 'first-device' || mode === 'subscriber-device') {
      // Initial hosted rollout is limited to the dedicated confirmed first-phone QA accounts.
      if (mode === 'first-device' && !firstDeviceTester && !savedNoteTester)
        return reply(403, {error: 'First-device rehearsal unavailable'});
      let registration;
      try {
        registration = await firstDeviceRegistration(user.id, config.audience, proof, mode);
      } catch {
        return reply(403, {error: 'Device confirmation unavailable'});
      }
      const response = await send(new URL('/rest/v1/rpc/' + registration.rpc, config.url), {
        method: 'POST', redirect: 'error',
        headers: {apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey, 'Content-Type': 'application/json'},
        body: JSON.stringify(registration.params),
      });
      const data = await response.json();
      if (!response.ok && data?.code === '42501') return reply(403, {error: 'First-device registration unavailable'});
      if (!response.ok || typeof data !== 'string' || !uuid.test(data)) return reply(503, {error: 'Registration unavailable'});
      if (registration.rpc === 'journal_cloud_begin_first_device' || registration.rpc === 'journal_cloud_begin_subscriber_device') return reply(200, {challengeId: data});
      if (data !== registration.params.p_vault) return reply(503, {error: 'Vault confirmation unavailable'});
      return reply(200, {vaultId: data});
    }
    const originalTester = user.email === 'test@sifia.app' && Boolean(user.email_confirmed_at);
    if (mode === 'subscriber-replacement' || mode === 'practice-replacement') {
      if (mode === 'practice-replacement' && !originalTester) return reply(403, {error: 'Rehearsal account required'});
      let params;
      try {
        params = await replacementDeviceParams(user.id, config.audience, proof, mode);
      } catch {
        return reply(403, {error: 'Recovery proof unavailable'});
      }
      const rpc = mode === 'subscriber-replacement' ? 'journal_cloud_replace_subscriber_device' : 'journal_cloud_replace_practice_device';
      const response = await send(new URL('/rest/v1/rpc/' + rpc, config.url), {
        method: 'POST', redirect: 'error',
        headers: {apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey, 'Content-Type': 'application/json'},
        body: JSON.stringify(params),
      });
      const data = await response.json();
      if (!response.ok && data?.code === '42501') return reply(403, {error: 'Device access unavailable'});
      if (response.ok && params.p_challenge === null && typeof data?.challengeId === 'string' && uuid.test(data.challengeId)
          && typeof data.vaultId === 'string' && uuid.test(data.vaultId))
        return reply(200, {challengeId: data.challengeId, vaultId: data.vaultId});
      if (mode === 'subscriber-replacement' && response.ok && params.p_challenge !== null &&
          isPracticeRecoveryWrapper(data) && data.vaultId === params.p_vault) return reply(200, data);
      if (mode === 'practice-replacement' && response.ok && params.p_challenge !== null && data?.enrolled === true) return reply(200, {enrolled: true});
      return reply(503, {error: 'Device enrollment unavailable'});
    }
    const pairedOperation = savedNoteTester && (binaryUpload || mode === 'practice-download'
      || mode === 'practice-enroll' || mode === 'practice-recovery');
    if (mode !== 'prepare' && !subscriberUpload && !pairedOperation && !originalTester && !(firstDeviceTester && (upload || mode === 'practice-download'))) {
      return reply(403, { error: 'Rehearsal account required' });
    }
    if (mode === 'practice-recovery') {
      let signed;
      try {
        signed = await verifyPracticeRecovery(user.id, config.audience, proof);
      } catch {
        return reply(403, {error: 'Signed recovery request required'});
      }
      const save = signed.action === 'save';
      if (savedNoteTester && save) return reply(403, {error: 'The registered vault already has a recovery envelope'});
      const name = savedNoteTester ? 'journal_cloud_saved_note_device_operation' : save ? 'journal_cloud_save_practice_vault_recovery' : 'journal_cloud_read_practice_vault_recovery';
      const params = {p_owner: user.id, p_device: '\\x' + signed.device, p_challenge: signed.challenge,
        ...(savedNoteTester ? {p_operation: 'wrapper'} : {})};
      const wrapper = signed.wrapper;
      const result = await send(new URL('/rest/v1/rpc/' + name, config.url), {
        method: 'POST', redirect: 'error',
        headers: {apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey, 'Content-Type': 'application/json'},
        body: JSON.stringify(wrapper ? {...params, p_vault: wrapper.vaultId,
          p_wrapped: '\\x' + wrapper.wrapped, p_digest: '\\x' + wrapper.fingerprint} : params),
      });
      const data = await result.json();
      if (!result.ok) {
        if (data?.code === '42501') return reply(403, {error: 'Practice device access unavailable'});
        if (save && data?.code === '23505') return reply(409, {error: 'A different practice vault is already saved'});
      } else if (save && data === wrapper?.vaultId) {
        return reply(200, {vaultId: data});
      } else if (!save && data === null) {
        return reply(404, {error: 'No practice recovery wrapper saved'});
      } else if (!save && isPracticeRecoveryWrapper(data)) {
        return reply(200, {wrapper: data});
      }
      return reply(503, {error: 'Practice vault recovery unavailable'});
    }
    if (mode === 'practice-enroll') {
      let keys;
      try {
        keys = await verifyPracticeEnrollment(user.id, config.audience, proof);
      } catch {
        return reply(403, {error: 'Both devices must confirm this enrollment'});
      }
      const enrollRpc = savedNoteTester ? 'journal_cloud_saved_note_device_operation' : 'journal_cloud_enroll_practice_device';
      const approver = '\\x' + keys.approver;
      const result = await send(new URL('/rest/v1/rpc/' + enrollRpc, config.url), {
        method: 'POST', redirect: 'error',
        headers: {apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey, 'Content-Type': 'application/json'},
        body: JSON.stringify({p_owner: user.id, ...(savedNoteTester ? {p_operation: 'enroll', p_device: approver} : {p_approver: approver}),
          p_candidate: '\\x' + keys.candidate, p_challenge: keys.challenge}),
      });
      const outcome = await result.json();
      if (result.ok && outcome === true) return reply(200, {status: 'enrolled', fingerprint: keys.candidate});
      if (!result.ok && outcome?.code === '42501') return reply(403, {error: 'Device enrollment unavailable'});
      return reply(503, {error: 'Enrollment confirmation unavailable'});
    }
    if (mode === 'practice-download') {
      let verified;
      try {
        verified = await verifyPracticeDownload(user.id, config.audience, proof);
      } catch {
        return reply(403, { error: 'Device signature rejected' });
      }
      return await downloadPracticeFile(config, send, verified, request.headers.get('Accept') === 'application/octet-stream', firstDeviceTester,
        new URL(request.url).searchParams.get('access') === 'expired', savedNoteTester);
    }
    let verified;
    try {
      verified = await verifySnapshotProof(user.id, config.audience, proof,
        subscriberUpload ? 'journal-cloud/subscriber-upload/v1' : upload ? 'journal-cloud/upload-practice/v1' : 'journal-cloud/prepare-snapshot/v1');
    } catch {
      return reply(403, { error: 'Device signature rejected' });
    }
    let bytes;
    if (upload) {
      try {
        if (binaryUpload) {
          if (verified.ciphertextBytes > binaryFileLimit) return reply(413, {error: 'Backup file too large'});
          bytes = await boundedBody(request, verified.ciphertextBytes);
          if (bytes.length !== verified.ciphertextBytes || await sha256Hex(bytes) !== verified.manifestSha256) {
            return reply(400, {error: 'Backup file does not match the signed request'});
          }
        } else {
          bytes = await checkedPracticeBytes(proof.ciphertext, verified.ciphertextBytes, verified.manifestSha256);
        }
      } catch {
        return reply(400, { error: 'Backup file does not match the signed request' });
      }
    }
    const reserveRpc = subscriberUpload ? 'journal_cloud_reserve_subscriber_backup' : 'journal_cloud_prepare_from_verified_device';
    const result = await send(new URL('/rest/v1/rpc/' + reserveRpc, config.url), {
      method: 'POST', redirect: 'error',
      headers: { apikey: config.serviceRoleKey, Authorization: 'Bearer ' + config.serviceRoleKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_owner: verified.ownerId, p_fingerprint: '\\x' + verified.fingerprint, p_challenge: verified.challengeId,
        p_snapshot: verified.snapshotId, p_bytes: verified.ciphertextBytes, p_manifest_sha256: '\\x' + verified.manifestSha256,
      }),
    });
    const data = await result.json();
    if (result.ok && data === verified.snapshotId) {
      if (bytes) return await storeVerifiedFile(config, send, verified, bytes, subscriberUpload);
      return reply(200, { snapshotId: data, status: 'prepared' });
    }
    if (!result.ok) {
      if (data?.code === '42501') return reply(403, { error: 'Device, challenge or subscription unavailable' });
      if (data?.code === '23514') return reply(409, { error: 'Storage limit reached' });
      if (data?.code === '22023') return reply(409, { error: 'Snapshot request conflicts with reservation' });
    }
  } catch {
    // Return a retryable error without logging the token or signed request.
  }
  return reply(503, { error: 'Backup preparation unavailable' });
}
