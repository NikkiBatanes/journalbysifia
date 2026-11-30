import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { firstDeviceRegistration, replacementDeviceParams, verifySnapshotProof } from '../supabase/functions/_shared/journalSnapshotProof.ts';

import { handleJournalCloudPrepare } from '../supabase/functions/_shared/journalCloudPrepareHandler.ts';

// The native signer must accept these operations with an empty ciphertext.
for (const [platform, path, end] of [
  ['iOS', '../ios/JournalArchiveCrypto/Sources/JournalArchiveCrypto.mm', 'if (![[NSUUID'],
  ['Android', '../android/app/src/main/java/app/journal/sifia/archivecrypto/JournalArchiveCryptoModule.kt', 'require(message.length'],
]) {
  const implementation = readFileSync(new URL(path, import.meta.url), 'utf8');
  const start = implementation.indexOf('withoutArchive =');
  const stop = implementation.indexOf(end, start);
  assert.ok(start >= 0 && stop > start, platform + ' signing guard');
  const operations = implementation.slice(start, stop).match(/journal-cloud\/[a-z-]+\/v1/g) ?? [];
  assert.deepEqual(operations.sort(), [
    'journal-cloud/download-practice/v1', 'journal-cloud/enroll-practice/v1', 'journal-cloud/first-device/v1', 'journal-cloud/lost-device/v1', 'journal-cloud/subscriber-history/v1', 'journal-cloud/vault-recovery/v1',
  ], platform + ' operations allowed without archive bytes');
}

const owner = '550e8400-e29b-41d4-a716-446655440000';
const audience = 'journal-test';
const challenge = crypto.randomUUID();
const snapshot = crypto.randomUUID();
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const { x, y } = publicKey.export({ format: 'jwk' });
const rawKey = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
const replacementKeys = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
const replacementJwk = replacementKeys.publicKey.export({format: 'jwk'});
const replacementKeyHex = '04' + Buffer.from(replacementJwk.x, 'base64url').toString('hex') + Buffer.from(replacementJwk.y, 'base64url').toString('hex');
const replacementFingerprint = createHash('sha256').update(Buffer.from(replacementKeyHex, 'hex')).digest('hex');
if (process.env.JOURNAL_ENROLLMENT_TEST_BINARY) {
  const publicKeyHex = rawKey.toString('hex');
  const {wrapped, fingerprint, proof: recovery, replacement} = JSON.parse(execFileSync(
    process.env.JOURNAL_ENROLLMENT_TEST_BINARY, ['subscriber-proof', owner, audience, challenge, snapshot, publicKeyHex, replacementKeyHex],
    {encoding: 'utf8'}));
  const message = JSON.stringify(['journal-cloud/subscriber-device/v1', audience, owner, challenge, snapshot, recovery.commitment]);
  const request = {action: 'confirm', publicKeyHex, challengeId: challenge, wrapper: {vaultId: snapshot, wrapped, fingerprint},
    verifierHex: recovery.verifierHex, recoverySignatureHex: recovery.recoverySignatureHex,
    signatureHex: sign('sha256', Buffer.from(message), {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('hex')};
  const verified = await firstDeviceRegistration(owner, audience, request, 'subscriber-device');
  assert.equal(verified.rpc, 'journal_cloud_confirm_subscriber_device');
  assert.equal(verified.params.p_vault, snapshot);
  assert.equal(replacement.verifierHex, recovery.verifierHex);
  const replacementMessage = JSON.stringify(['journal-cloud/subscriber-replacement/v1', audience, owner, challenge, snapshot, replacementKeyHex]);
  const params = await replacementDeviceParams(owner, audience, {action:'enroll', publicKeyHex:replacementKeyHex, challengeId:challenge, vaultId:snapshot,
    ...replacement, signatureHex:sign('sha256', Buffer.from(replacementMessage), {key:replacementKeys.privateKey,dsaEncoding:'ieee-p1363'}).toString('hex')
  }, 'subscriber-replacement');
  assert.equal(params.p_vault, snapshot);
  assert.equal(params.p_candidate, '\\x' + replacementFingerprint);
  assert.notEqual(params.p_candidate, verified.params.p_candidate);
  console.log('Native replacement recovery proof verified against the original vault verifier.');
}
const hash = 'aa'.repeat(32);
const payload = JSON.stringify(['journal-cloud/prepare-snapshot/v1', audience, owner, challenge, snapshot, 123, hash]);
const proof = {
  publicKeyHex: rawKey.toString('hex'),
  signatureHex: sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('hex'),
  challengeId: challenge, snapshotId: snapshot, ciphertextBytes: 123, manifestSha256: hash,
};
assert.deepEqual(await verifySnapshotProof(owner, audience, proof), {
  ownerId: owner, challengeId: challenge, snapshotId: snapshot, ciphertextBytes: 123,
  manifestSha256: hash, fingerprint: createHash('sha256').update(rawKey).digest('hex'),
});
for (const change of [
  { challengeId: crypto.randomUUID() }, { snapshotId: crypto.randomUUID() }, { ciphertextBytes: 124 },
  { ciphertextBytes: 1.5 }, { manifestSha256: 'bb'.repeat(32) }, { signatureHex: '00'.repeat(64) },
  { publicKeyHex: '04' + '00'.repeat(64) }, { signatureHex: 'aa' }, { manifestSha256: null },
]) {
  await assert.rejects(verifySnapshotProof(owner, audience, { ...proof, ...change }));
}
await assert.rejects(verifySnapshotProof(crypto.randomUUID(), audience, proof));
await assert.rejects(verifySnapshotProof(owner, 'other-project', proof));
console.log('Snapshot proof: valid signature and fingerprint verified; 11 invalid requests rejected.');

const config = { url: 'https://example.invalid', anonKey: 'test-public', serviceRoleKey: 'test-service', audience };
const fingerprint = createHash('sha256').update(rawKey).digest('hex');
async function exercise({
  body = JSON.stringify(proof), headers = { Authorization: 'Bearer test-session' },
  expectedStatus, authResponse = Response.json({ id: owner }),
  rpcResponse = Response.json(snapshot), expectedCalls = 2,
}) {
  const calls = [];
  const request = new Request(config.url, { method: 'POST', headers, body });
  const response = await handleJournalCloudPrepare(request, config, async (url, init) => {
    calls.push([url.pathname, init]);
    return calls.length === 1 ? authResponse : rpcResponse;
  });
  assert.equal(response.status, expectedStatus);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(calls.length, expectedCalls);
  if (calls.length) {
    assert.equal(calls[0][0], '/auth/v1/user');
    assert.equal(calls[0][1].headers.apikey, config.anonKey);
    assert.equal(calls[0][1].headers.Authorization, 'Bearer test-session');
  }
  if (calls.length === 2) {
    assert.equal(calls[1][0], '/rest/v1/rpc/journal_cloud_prepare_from_verified_device');
    assert.equal(calls[1][1].headers.Authorization, 'Bearer ' + config.serviceRoleKey);
    assert.equal(calls[1][1].headers.apikey, config.serviceRoleKey);
    assert.deepEqual(JSON.parse(calls[1][1].body), {
      p_owner: owner, p_fingerprint: '\\x' + fingerprint, p_challenge: challenge,
      p_snapshot: snapshot, p_bytes: 123, p_manifest_sha256: '\\x' + hash,
    });
  }
  if (response.ok) assert.deepEqual(await response.json(), { snapshotId: snapshot, status: 'prepared' });
}
await exercise({ body: JSON.stringify({ ...proof, ownerId: crypto.randomUUID() }), expectedStatus: 200 });
await exercise({ headers: {}, expectedStatus: 401, expectedCalls: 0 });
await exercise({ body: 'invalid JSON', expectedStatus: 400, expectedCalls: 0 });
await exercise({ body: 'x'.repeat(4097), expectedStatus: 413, expectedCalls: 0 });
await exercise({ headers: { Authorization: 'Bearer test-session', 'Content-Length': '4097' }, expectedStatus: 413, expectedCalls: 0 });
await exercise({ authResponse: new Response(null, { status: 401 }), expectedStatus: 401, expectedCalls: 1 });
await exercise({ authResponse: new Response(null, { status: 503 }), expectedStatus: 503, expectedCalls: 1 });
await exercise({ authResponse: Response.json({ id: owner, is_anonymous: true }), expectedStatus: 403, expectedCalls: 1 });
await exercise({ authResponse: Response.json({ id: crypto.randomUUID() }), expectedStatus: 403, expectedCalls: 1 });
await exercise({ body: JSON.stringify({ ...proof, ciphertextBytes: 124 }), expectedStatus: 403, expectedCalls: 1 });
for (const [code, expectedStatus] of [['42501', 403], ['23514', 409], ['22023', 409], ['unexpected', 503]]) {
  await exercise({ rpcResponse: Response.json({ code }, { status: 400 }), expectedStatus });
}
await exercise({ rpcResponse: Response.json(crypto.randomUUID()), expectedStatus: 503 });
console.log('Snapshot preparation HTTP handler: 15 scenarios passed with mocked Auth and database responses.');

let file = Buffer.from([1, 2, 3, 4]);
let fileHash = createHash('sha256').update(file).digest('hex');
const fileProof = {
  ...proof, ciphertextBytes: file.length, manifestSha256: fileHash, ciphertext: file.toString('base64'),
};
const fileOperation = 'journal-cloud/upload-practice/v1';
const signFile = (op, id, snapshotId) => sign('sha256', Buffer.from(JSON.stringify(
  [op, audience, owner, id, snapshotId, file.length, fileHash])),
  { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('hex');
async function uploadCase({ mode = 'practice-upload', change = {}, snapshotId = snapshot, op = fileOperation, email = 'test@sifia.app',
  quota = true, writeStatus = 200, stored, readStatus = 200, confirmationStatus = 200, status = 200, count = 5, binary = false, payload = file } = {}) {
  const subscriber = mode === 'subscriber-upload';
  const id = crypto.randomUUID();
  const body = { ...fileProof, snapshotId, ciphertextBytes: file.length, manifestSha256: fileHash, challengeId: id, signatureHex: signFile(op, id, snapshotId), ...change };
  const headers = { Authorization: 'Bearer test-session' };
  if (binary) {
    delete body.ciphertext;
    headers['Content-Type'] = 'application/octet-stream';
    headers['X-Journal-Proof'] = JSON.stringify(body);
  }
  let storedBytes = stored;
  const calls = [];
  const path = (subscriber ? 'journal-cloud-backups/' : 'journal-cloud-signed-practice/') + owner + '/' + snapshotId + '.bin';
  const response = await handleJournalCloudPrepare(new Request(config.url, {
    method: 'POST', headers, body: binary ? payload : JSON.stringify(body),
  }), config, async (url, init) => {
    calls.push(url.pathname);
    if (url.pathname !== '/auth/v1/user') assert.equal(init.headers.Authorization, 'Bearer ' + config.serviceRoleKey);
    switch (url.pathname) {
      case '/auth/v1/user':
        return Response.json({ id: owner, email, email_confirmed_at: '2026-01-01' });
      case '/rest/v1/rpc/' + (subscriber ? 'journal_cloud_reserve_subscriber_backup' : 'journal_cloud_prepare_from_verified_device'):
        assert.deepEqual(JSON.parse(init.body), {p_owner: owner, p_fingerprint: '\\x' + fingerprint, p_challenge: id,
          p_snapshot: snapshotId, p_bytes: file.length, p_manifest_sha256: '\\x' + fileHash});
        return quota ? Response.json(snapshotId) : Response.json({ code: '23514' }, { status: 400 });
      case '/rest/v1/rpc/' + (subscriber ? 'journal_cloud_confirm_subscriber_upload' : 'journal_cloud_confirm_practice_upload'):
        assert.deepEqual(JSON.parse(init.body), {p_owner: owner, p_snapshot: snapshotId, p_verified_bytes: file.length, p_verified_sha256: '\\x'+fileHash,
          ...(subscriber ? {p_fingerprint: '\\x' + fingerprint} : {})});
        return Response.json(snapshotId, {status: confirmationStatus});
      case '/storage/v1/object/' + path:
        assert.equal(init.method, 'POST');
        assert.equal(init.headers['x-upsert'], 'false');
        assert.equal(init.headers.Authorization, 'Bearer ' + config.serviceRoleKey);
        assert.deepEqual(Buffer.from(init.body), file);
        if (writeStatus === 200 && storedBytes === undefined) storedBytes = Buffer.from(init.body);
        return new Response(null, { status: writeStatus });
      case '/storage/v1/object/authenticated/' + path:
        return new Response(storedBytes, { status: readStatus });
      default:
        throw new Error('Unexpected route');
    }
  }, mode);
  assert.equal(response.status, status);
  assert.equal(calls.length, count);
  if (response.ok) assert.deepEqual(await response.json(), { snapshotId, status: 'stored', verifiedBytes: file.length });
  return storedBytes;
}
const subscriberUpload = {mode: 'subscriber-upload', op: 'journal-cloud/subscriber-upload/v1', binary: true, email: 'subscriber@example.invalid'};
await uploadCase(subscriberUpload);
await uploadCase({...subscriberUpload, writeStatus: 409, stored: file});
await uploadCase({...subscriberUpload, quota: false, status: 409, count: 2});
await uploadCase({...subscriberUpload, stored: Buffer.from([1, 2, 3, 9]), status: 409, count: 4});
await uploadCase({...subscriberUpload, op: fileOperation, status: 403, count: 1});
await uploadCase({...subscriberUpload, binary: false, status: 400, count: 1});
await uploadCase({...subscriberUpload, confirmationStatus: 503, status: 503});
await uploadCase({...subscriberUpload, payload: Buffer.from([1, 2, 3, 8]), status: 400, count: 1});
const challengeCalls = [];
const beginResponse = await handleJournalCloudPrepare(new Request(config.url, {method: 'POST',
  headers: {Authorization: 'Bearer test-session'}, body: JSON.stringify({action: 'begin', publicKeyHex: proof.publicKeyHex})}),
  config, async (url, init) => {
    challengeCalls.push(url.pathname);
    if (url.pathname === '/auth/v1/user') return Response.json({id: owner});
    assert.equal(init.headers.Authorization, 'Bearer ' + config.serviceRoleKey);
    assert.deepEqual(JSON.parse(init.body), {p_owner: owner, p_fingerprint: '\\x' + fingerprint});
    return Response.json(challenge);
  }, 'subscriber-upload');
assert.deepEqual(challengeCalls, ['/auth/v1/user','/rest/v1/rpc/journal_cloud_begin_subscriber_upload']);
assert.equal(beginResponse.status, 200);
assert.deepEqual(await beginResponse.json(), {challengeId: challenge});
console.log('Subscriber backup upload: 9 challenge, signature, quota, storage and confirmation scenarios passed.');

const androidFirstPhone = 'journal-first-android-qa-31@example.org';
await uploadCase();
await uploadCase({email: androidFirstPhone});
await uploadCase({ email: 'journal-first-device-qa-26@example.org' });
await uploadCase({ confirmationStatus: 503, status: 503 });
await uploadCase({ writeStatus: 409, stored: file });
await uploadCase({ stored: Buffer.from([1, 2, 3, 9]), status: 409, count: 4 });
await uploadCase({ readStatus: 404, status: 503, count: 4 });
await uploadCase({ change: { ciphertext: 'BAQDBA==' }, status: 400, count: 1 });
await uploadCase({ op: 'journal-cloud/prepare-snapshot/v1', status: 403, count: 1 });
await uploadCase({ email: 'different@example.invalid', status: 403, count: 1 });
await uploadCase({ quota: false, status: 409, count: 2 });
console.log('Signed practice upload: 11 HTTP scenarios passed with simulated Auth, quota and Storage.');

async function downloadCase({ expired = false, operation = 'journal-cloud/download-practice/v1', allowed = true,
  email = 'test@sifia.app', selection = snapshot, saved = file, metadata = {bytes: file.length, sha256: fileHash}, expected = 200, callsExpected = 3, binary = false } = {}) {
  const id = crypto.randomUUID();
  const message = JSON.stringify([operation, audience, owner, id, selection]);
  const body = JSON.stringify({challengeId: id, snapshotId: selection, publicKeyHex: proof.publicKeyHex,
    signatureHex: sign('sha256', Buffer.from(message), {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('hex')});
  const paths = [];
  const response = await handleJournalCloudPrepare(new Request(config.url + (expired ? '?access=expired' : ''), {method: 'POST',
    headers: {Authorization: 'Bearer test-session', Accept: binary ? 'application/octet-stream' : 'application/json'}, body}), config, async (url, init) => {
    paths.push(url.pathname);
    if (url.pathname === '/auth/v1/user') return Response.json({id: owner, email, email_confirmed_at: '2026-01-01'});
    const latest = selection === 'latest';
    const list = selection === 'versions';
    const firstPhone = email === 'journal-first-device-qa-26@example.org' || email === androidFirstPhone;
    const rpc = expired ? 'journal_cloud_authorize_expired_restore' : firstPhone ? (list ? 'journal_cloud_list_first_phone_backups' : 'journal_cloud_authorize_first_phone_download') : list ? 'journal_cloud_list_practice_backups' : latest ? 'journal_cloud_authorize_latest_practice_download' : 'journal_cloud_authorize_practice_download';
    if (url.pathname === '/rest/v1/rpc/' + rpc) {
      assert.deepEqual(JSON.parse(init.body), {p_owner: owner, p_fingerprint: '\\x'+fingerprint, p_challenge: id, ...(latest || list ? {} : {p_snapshot: snapshot})});
      return allowed ? Response.json(metadata) : Response.json({code:'42501'}, {status:403});
    }
    assert.equal(url.pathname, '/storage/v1/object/authenticated/journal-cloud-signed-practice/'+owner+'/'+snapshot+'.bin');
    return new Response(saved);
  }, 'practice-download');
  assert.equal(response.status, expected);
  assert.equal(paths.length, callsExpected);
  if (response.ok && selection === 'versions') assert.deepEqual((await response.json()).versions, metadata);
  else if (response.ok && binary) {
    assert.equal(response.headers.get('content-type'), 'application/octet-stream');
    assert.equal(response.headers.get('x-journal-snapshot-id'), snapshot);
    assert.equal(response.headers.get('x-journal-sha256'), fileHash);
    const result = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(result, file);
    return result;
  } else if (response.ok) assert.deepEqual(await response.json(), {snapshotId:snapshot, ciphertext:file.toString('base64'), sha256:fileHash, verifiedBytes:file.length});
}
await downloadCase();
await downloadCase({expired:true, email:androidFirstPhone, binary:true});
await downloadCase({expired:true, email:androidFirstPhone, selection:'versions', metadata:[], callsExpected:2});
await downloadCase({expired:true, email:androidFirstPhone, allowed:false, expected:403, callsExpected:2});
await downloadCase({expired:true, expected:403, callsExpected:1});
await downloadCase({email: androidFirstPhone});
await downloadCase({email:'journal-first-device-qa-26@example.org'});
await downloadCase({email:'journal-first-device-qa-26@example.org', selection:'latest', expected:403, callsExpected:1});
await downloadCase({email:'different@example.invalid', expected:403, callsExpected:1});
await downloadCase({operation:fileOperation, expected:403, callsExpected:1});
await downloadCase({allowed:false, expected:403, callsExpected:2});
await downloadCase({metadata:{bytes:16385,sha256:fileHash}, expected:503, callsExpected:2});
await downloadCase({saved:Buffer.from([4,3,2,1]), expected:409});
await downloadCase({saved:Buffer.from([1]), expected:409});
await downloadCase({selection:'latest', metadata:{bytes:file.length, sha256:fileHash, snapshotId:snapshot}});
await downloadCase({selection:'latest', metadata:{bytes:file.length, sha256:fileHash}, expected:503, callsExpected:2});
await downloadCase({selection:'latest', allowed:false, expected:403, callsExpected:2});
console.log('Signed practice download: 13 HTTP scenarios passed.');

for (const metadata of [[], [{snapshotId:snapshot, createdAt:'2026-11-28T03:00:00Z', bytes:2141}]]) {
  for (const email of ['journal-first-device-qa-26@example.org', androidFirstPhone]) {
    await downloadCase({email, selection:'versions', metadata, callsExpected:2});
  }
}
await downloadCase({email:'journal-first-device-qa-26@example.org', selection:'versions', allowed:false, expected:403, callsExpected:2});
await downloadCase({selection:'versions', metadata:[{snapshotId:snapshot,createdAt:'2026-11-27T14:20:00Z',bytes:2141}], callsExpected:2});
await downloadCase({selection:'versions', allowed:false, expected:403, callsExpected:2});
await downloadCase({selection:'versions', metadata:[{snapshotId:snapshot}], expected:503, callsExpected:2});
console.log('Signed practice version listing: 8 HTTP scenarios passed.');

// Optional host-generated encrypted PNG archive and its destination, for native recovery.
const [source, destination, newerSource] = process.argv.slice(2);
file = source ? readFileSync(source) : Buffer.alloc(1920000, 0xa5);
assert.ok(file.length > 16384 && file.length <= 2 * 1024 * 1024);
fileHash = createHash('sha256').update(file).digest('hex');
const storedArchive = await uploadCase({binary: true});
await uploadCase({binary: true, writeStatus: 409, stored: storedArchive});
await uploadCase({binary: true, payload: file.subarray(1), status: 400, count: 1});
const corrupt = Buffer.from(file);
corrupt[corrupt.length - 1] ^= 1;
await uploadCase({binary: true, payload: corrupt, status: 400, count: 1});
await uploadCase({binary: true, stored: corrupt, status: 409, count: 4});
const received = await downloadCase({binary: true, saved: storedArchive});
await downloadCase({binary: true, saved: corrupt, expected: 409});
await downloadCase({binary: true, allowed: false, expected: 403, callsExpected: 2});
file = Buffer.alloc(2 * 1024 * 1024 + 1);
fileHash = createHash('sha256').update(file).digest('hex');
await uploadCase({binary: true, status: 413, count: 1});
assert.deepEqual(received, storedArchive);
console.log('Binary practice transfer: 9 cases passed using simulated services.');

const newPhone = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
const newKey = newPhone.publicKey.export({format: 'jwk'});
const newPublic = Buffer.concat([Buffer.from([4]), Buffer.from(newKey.x,'base64url'), Buffer.from(newKey.y,'base64url')]);
const pairingMessage = JSON.stringify(['journal-cloud/enroll-practice/v1', audience, owner, challenge,
  proof.publicKeyHex, newPublic.toString('hex')]);
function pairingSignature(key) {
  return sign('sha256', Buffer.from(pairingMessage), {key, dsaEncoding: 'ieee-p1363'}).toString('hex');
}
const pair = {challengeId: challenge, approver: {publicKeyHex: proof.publicKeyHex, signatureHex: pairingSignature(privateKey)},
  candidate: {publicKeyHex: newPublic.toString('hex'), signatureHex: pairingSignature(newPhone.privateKey)}};
const candidateFingerprint = createHash('sha256').update(newPublic).digest('hex');
async function enrollmentCase({body = pair, account = owner, email = 'test@sifia.app', audienceOverride = audience,
  dbAllows = true, expectedStatus = 200, expectedCalls = 2} = {}) {
  let calls = 0;
  const response = await handleJournalCloudPrepare(new Request(config.url, {method: 'POST',
    headers: {Authorization: 'Bearer test-session'}, body: JSON.stringify(body)}), {...config, audience: audienceOverride},
    async (url, init) => {
      calls++;
      if (url.pathname === '/auth/v1/user') return Response.json({id: account, email, email_confirmed_at: '2026-01-01'});
      assert.equal(url.pathname, '/rest/v1/rpc/journal_cloud_enroll_practice_device');
      assert.deepEqual(JSON.parse(init.body), {p_owner: owner, p_approver: '\\x'+fingerprint,
        p_candidate: '\\x'+candidateFingerprint, p_challenge: challenge});
      return dbAllows ? Response.json(true) : Response.json({code: '42501'}, {status: 403});
    }, 'practice-enroll');
  assert.equal(response.status, expectedStatus);
  assert.equal(calls, expectedCalls);
  if (response.ok) assert.deepEqual(await response.json(), {status: 'enrolled', fingerprint: candidateFingerprint});
}
await enrollmentCase();
await enrollmentCase({dbAllows: false, expectedStatus: 403});
for (const change of [{body: {...pair, approver: pair.candidate}}, {body: {...pair, candidate: pair.approver}},
  {body: {...pair, challengeId: crypto.randomUUID()}}, {body: {...pair, candidate: {...pair.candidate, signatureHex: proof.signatureHex}}},
  {body: {...pair, approver: pair.candidate, candidate: pair.approver}}, {account: crypto.randomUUID()},
  {audienceOverride: 'different-project'}, {email: 'other@example.org'}]) {
  await enrollmentCase({...change, expectedStatus: 403, expectedCalls: 1});
}
console.log('Two-device practice enrollment: 10 HTTP scenarios passed with two generated keys and simulated Auth/database.');

const recoveryWrapper = {vaultId: snapshot, wrapped: '01' + 'ab'.repeat(72), fingerprint: hash};
function recoveryRequest(action) {
  const message = ['journal-cloud/vault-recovery/v1', audience, owner, challenge, action];
  if (action === 'save') message.push(snapshot, recoveryWrapper.wrapped, hash);
  return {action, challengeId: challenge, publicKeyHex: proof.publicKeyHex,
    signatureHex: sign('sha256', Buffer.from(JSON.stringify(message)),
      {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('hex'),
    ...(action === 'save' && {wrapper: recoveryWrapper})};
}
async function recoveryCase(request, rpcValue, expectedStatus, expectedBody, dbStatus = 200, expectedCalls = 2) {
  let calls = 0;
  const response = await handleJournalCloudPrepare(new Request(config.url, {method: 'POST',
    headers: {Authorization: 'Bearer test-session'}, body: JSON.stringify(request)}), config, async (url, init) => {
    calls++;
    if (calls === 1) return Response.json({id: owner, email: 'test@sifia.app', email_confirmed_at: '2026-01-01'});
    assert.equal(url.pathname, '/rest/v1/rpc/journal_cloud_' + request.action + '_practice_vault_recovery');
    assert.deepEqual(JSON.parse(init.body), {p_owner: owner, p_device: '\\x' + fingerprint, p_challenge: challenge,
      ...(request.action === 'save' && {p_vault: snapshot, p_wrapped: '\\x' + recoveryWrapper.wrapped, p_digest: '\\x' + hash})});
    return Response.json(rpcValue, {status: dbStatus});
  }, 'practice-recovery');
  assert.equal(calls, expectedCalls);
  assert.equal(response.status, expectedStatus);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  if (expectedBody) assert.deepEqual(await response.json(), expectedBody);
}
const saveRecovery = recoveryRequest('save');
const readRecovery = recoveryRequest('read');
await recoveryCase(saveRecovery, snapshot, 200, {vaultId: snapshot});
await recoveryCase(readRecovery, recoveryWrapper, 200, {wrapper: recoveryWrapper});
await recoveryCase(readRecovery, null, 404);
await recoveryCase(saveRecovery, {code: '23505'}, 409, undefined, 409);
await recoveryCase(readRecovery, {code: '42501'}, 403, undefined, 403);
await recoveryCase(readRecovery, {...recoveryWrapper, code: 'unexpected'}, 503);
for (const request of [{...readRecovery, signatureHex: saveRecovery.signatureHex},
  {...saveRecovery, wrapper: {...recoveryWrapper, vaultId: crypto.randomUUID()}},
  {...saveRecovery, wrapper: {...recoveryWrapper, wrapped: '01' + 'bc'.repeat(72)}},
  {...saveRecovery, wrapper: {...recoveryWrapper, fingerprint: 'ab'.repeat(32)}},
  {...readRecovery, challengeId: crypto.randomUUID()}, {...saveRecovery, recoveryCode: 'unexpected'}]) {
  await recoveryCase(request, null, 403, undefined, 200, 1);
}
console.log('Practice vault recovery: 12 signed-request and response cases passed using simulated Auth and RPC.');

const recoveryKeys = generateKeyPairSync('ed25519');
const verifierHex = Buffer.from(recoveryKeys.publicKey.export({format:'jwk'}).x,'base64url').toString('hex');
const replacementMessage = Buffer.from(JSON.stringify(['journal-cloud/lost-device/v1', audience, owner, challenge, snapshot, proof.publicKeyHex]));
const enrollment = {action:'enroll', publicKeyHex:proof.publicKeyHex, challengeId:challenge, vaultId:snapshot, verifierHex,
  signatureHex:sign('sha256',replacementMessage,{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('hex'),
  recoverySignatureHex:sign(null,replacementMessage,recoveryKeys.privateKey).toString('hex')};
async function replacementCase(body, expected, dbCalls, dbValue, dbStatus = 200, mode = 'practice-replacement') {
  let writes = 0;
  const response = await handleJournalCloudPrepare(new Request(config.url,{method:'POST',
    headers:{Authorization:'Bearer test-session'},body:JSON.stringify(body)}),config,async (url,init) => {
    if (url.pathname === '/auth/v1/user') return Response.json({id:owner,email:mode === 'subscriber-replacement' ? 'subscriber@example.org' : 'test@sifia.app',email_confirmed_at:'2026-01-01'});
    assert.equal(url.pathname,mode === 'subscriber-replacement' ? '/rest/v1/rpc/journal_cloud_replace_subscriber_device' : '/rest/v1/rpc/journal_cloud_replace_practice_device');
    const finish = body.action === 'enroll';
    assert.deepEqual(JSON.parse(init.body),{p_owner:owner,p_candidate:'\\x'+fingerprint,p_challenge:finish?challenge:null,
      p_vault:finish?snapshot:null,p_verifier:finish?'\\x'+verifierHex:null});
    writes++;
    return Response.json(dbValue,{status:dbStatus});
  },mode);
  assert.equal(response.status,expected); assert.equal(writes,dbCalls);
  if (mode === 'subscriber-replacement' && expected === 200) assert.deepEqual(await response.json(),dbValue);
}
await replacementCase({action:'challenge',publicKeyHex:proof.publicKeyHex},200,1,{vaultId:snapshot,challengeId:challenge});
await replacementCase(enrollment,200,1,{enrolled:true});
await replacementCase(enrollment,403,1,{code:'42501'},403);
for (const changed of [{challengeId:crypto.randomUUID()},{vaultId:crypto.randomUUID()},{publicKeyHex:'04'+'ab'.repeat(64)},
  {recoverySignatureHex:'00'.repeat(64)},{signatureHex:'00'.repeat(64)},{verifierHex:'00'.repeat(32)},{p_owner:owner}]) {
  await replacementCase({...enrollment,...changed},403,0,null);
}
console.log('Lost-phone recovery: 10 signed request cases passed with simulated Auth and database.');

const subscriberMessage = Buffer.from(JSON.stringify(['journal-cloud/subscriber-replacement/v1', audience, owner, challenge, snapshot, proof.publicKeyHex]));
const subscriberReplacement = {...enrollment,
  signatureHex: sign('sha256', subscriberMessage, {key:privateKey,dsaEncoding:'ieee-p1363'}).toString('hex'),
  recoverySignatureHex: sign(null,subscriberMessage,recoveryKeys.privateKey).toString('hex')};
const originalEnvelope = {vaultId:snapshot,wrapped:'01'+'ab'.repeat(72),fingerprint:'cd'.repeat(32)};
const subscriberReplacementCase = (request,status,calls,data,dbStatus=200) =>
  replacementCase(request,status,calls,data,dbStatus,'subscriber-replacement');
await subscriberReplacementCase({action:'challenge',publicKeyHex:proof.publicKeyHex},200,1,{vaultId:snapshot,challengeId:challenge});
await subscriberReplacementCase(subscriberReplacement,200,1,originalEnvelope);
await subscriberReplacementCase(subscriberReplacement,403,1,{code:'42501'},403);
await subscriberReplacementCase(subscriberReplacement,503,1,{...originalEnvelope,vaultId:crypto.randomUUID()});
await subscriberReplacementCase(subscriberReplacement,503,1,{enrolled:true});
await subscriberReplacementCase(enrollment,403,0,null);
await replacementCase(subscriberReplacement,403,0,null);
for (const changed of [{signatureHex:enrollment.signatureHex},{recoverySignatureHex:enrollment.recoverySignatureHex},
  {vaultId:crypto.randomUUID()},{challengeId:crypto.randomUUID()}]) {
  await subscriberReplacementCase({...subscriberReplacement,...changed},403,0,null);
}
console.log('Subscriber replacement: 11 challenge, proof and envelope cases passed with simulated Auth and database.');

const firstDeviceCommitment = createHash('sha256').update(JSON.stringify(
  [proof.publicKeyHex, recoveryWrapper.wrapped, hash, verifierHex])).digest('hex');
const firstDeviceMessage = Buffer.from(JSON.stringify(['journal-cloud/first-device/v1', audience,
  owner, challenge, snapshot, firstDeviceCommitment]));
const firstConfirmation = {
  action: 'confirm', publicKeyHex: proof.publicKeyHex, challengeId: challenge, wrapper: recoveryWrapper, verifierHex,
  signatureHex: sign('sha256', firstDeviceMessage, {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('hex'),
  recoverySignatureHex: sign(null, firstDeviceMessage, recoveryKeys.privateKey).toString('hex'),
};
async function firstDeviceCase(body, expectedStatus, expectedCalls, dbValue, dbStatus = 200, email = 'journal-first-device-qa-26@example.org', authId = owner, confirmed = true, mode = 'first-device') {
  let calls = 0;
  const result = await handleJournalCloudPrepare(new Request(config.url, {method: 'POST',
    headers: {Authorization: 'Bearer test-session'}, body: JSON.stringify(body)}), config, async (url, init) => {
    if (url.pathname === '/auth/v1/user') return Response.json({id: authId, is_anonymous: false, email, email_confirmed_at: confirmed ? '2026-11-28' : null});
    calls++;
    const begin = body.action === 'challenge';
    assert.equal(url.pathname, '/rest/v1/rpc/journal_cloud_' + (begin ? 'begin' : 'confirm') + (mode === 'subscriber-device' ? '_subscriber_device' : '_first_device'));
    assert.equal(init.headers.Authorization, 'Bearer ' + config.serviceRoleKey);
    assert.deepEqual(JSON.parse(init.body), {p_owner: authId, p_candidate: '\\x' + fingerprint,
      ...(!begin && {p_challenge: challenge, p_vault: snapshot, p_wrapped: '\\x' + recoveryWrapper.wrapped,
        p_digest: '\\x' + hash, p_verifier: '\\x' + verifierHex})});
    return Response.json(dbValue, {status: dbStatus});
  }, mode);
  assert.equal(result.status, expectedStatus);
  assert.equal(calls, expectedCalls);
  if (result.ok) assert.deepEqual(await result.json(), body.action === 'challenge' ? {challengeId: challenge} : {vaultId: snapshot});
}
await firstDeviceCase({action: 'challenge', publicKeyHex: proof.publicKeyHex}, 200, 1, challenge);
await firstDeviceCase(firstConfirmation, 200, 1, snapshot);
await firstDeviceCase(firstConfirmation, 200, 1, snapshot, 200, androidFirstPhone);
await firstDeviceCase(firstConfirmation, 403, 1, {code: '42501'}, 403);
await firstDeviceCase(firstConfirmation, 503, 1, crypto.randomUUID());
for (const change of [
  {challengeId: crypto.randomUUID()}, {p_owner: owner}, {wrapper: {...recoveryWrapper, vaultId: crypto.randomUUID()}},
  {wrapper: {...recoveryWrapper, wrapped: '01' + 'cd'.repeat(72)}}, {wrapper: {...recoveryWrapper, fingerprint: 'ab'.repeat(32)}},
  {verifierHex: 'aa'.repeat(32)}, {signatureHex: enrollment.signatureHex}, {recoverySignatureHex: enrollment.recoverySignatureHex},
]) await firstDeviceCase({...firstConfirmation, ...change}, 403, 0, null);
await firstDeviceCase(firstConfirmation, 403, 0, null, 200, 'other@example.org');
const noteQA = 'journal-note-pair-qa-55@example.org';
const noteOwner = 'cec56f15-6a72-428a-bf78-a7ac123b701b';
const noteBegin = {action: 'challenge', publicKeyHex: proof.publicKeyHex};
await firstDeviceCase(noteBegin, 200, 1, challenge, 200, noteQA, noteOwner);
await firstDeviceCase(noteBegin, 403, 0, null, 200, noteQA, owner);
await firstDeviceCase(noteBegin, 403, 0, null, 200, noteQA, noteOwner, false);
console.log('First-device registration: 17 cases passed with generated signatures and simulated Auth/database.');

// Subscriber confirmations use their own signing domain and verified-billing RPCs.
const subscriberDeviceMessage = Buffer.from(JSON.stringify(['journal-cloud/subscriber-device/v1',
  audience, owner, challenge, snapshot, firstDeviceCommitment]));
const subscriberConfirmation = {
  ...firstConfirmation,
  signatureHex: sign('sha256', subscriberDeviceMessage, {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('hex'),
  recoverySignatureHex: sign(null, subscriberDeviceMessage, recoveryKeys.privateKey).toString('hex'),
};
const subscriberCase = (body, status, calls, data, dbStatus = 200) =>
  firstDeviceCase(body, status, calls, data, dbStatus, 'subscriber@example.org', owner, true, 'subscriber-device');
await subscriberCase(noteBegin, 200, 1, challenge);
await subscriberCase(subscriberConfirmation, 200, 1, snapshot);
await subscriberCase(firstConfirmation, 403, 0, null);
await subscriberCase({...subscriberConfirmation, recoverySignatureHex: firstConfirmation.recoverySignatureHex}, 403, 0, null);
await subscriberCase(subscriberConfirmation, 403, 1, {code: '42501'}, 403);
console.log('Subscriber first device: 5 request cases passed with simulated Auth/database.');

const historySignature = sign('sha256', Buffer.from(JSON.stringify([
  'journal-cloud/download-practice/v1', audience, noteOwner, challenge, 'versions',
])), {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('hex');
let historyCalls = 0;
const pairHistory = await handleJournalCloudPrepare(new Request(config.url, {
  method: 'POST', headers: {Authorization: 'Bearer test-session'},
  body: JSON.stringify({challengeId: challenge, snapshotId: 'versions', publicKeyHex: proof.publicKeyHex, signatureHex: historySignature}),
}), config, async (url, init) => {
  if (url.pathname === '/auth/v1/user') return Response.json({id: noteOwner, email: noteQA, email_confirmed_at: '2026-11-29'});
  assert.equal(url.pathname, '/rest/v1/rpc/journal_cloud_saved_note_device_operation');
  assert.deepEqual(JSON.parse(init.body), {p_owner: noteOwner, p_challenge: challenge, p_device: '\\x' + fingerprint, p_operation: 'versions'});
  historyCalls++;
  return Response.json([]);
}, 'practice-download');
assert.equal(pairHistory.status, 200);
assert.equal(historyCalls, 1);
assert.deepEqual(await pairHistory.json(), {versions: []});
console.log('Saved-note pair: signed history used the dedicated practice account and device.');

const subscriberSignature = sign('sha256', Buffer.from(JSON.stringify([
  'journal-cloud/subscriber-history/v1', audience, owner, challenge,
])), {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('hex');
const listRequest = {action: 'list', publicKeyHex: proof.publicKeyHex, signatureHex: subscriberSignature, challengeId: challenge};
const version = {snapshotId: snapshot, createdAt: '2026-11-29T12:00:00Z', bytes: 123};

async function historyCall(body, rpc, responseData, expectedStatus, dbStatus = 200, deviceFingerprint = fingerprint) {
  let calls = 0;
  const response = await handleJournalCloudPrepare(new Request(config.url, {
    method: 'POST', headers: {Authorization: 'Bearer test-session'}, body: JSON.stringify(body),
  }), config, async (url, init) => {
    if (url.pathname === '/auth/v1/user') return Response.json({id: owner});
    assert.equal(url.pathname, '/rest/v1/rpc/' + rpc);
    assert.equal(init.headers.Authorization, 'Bearer test-service');
    assert.deepEqual(JSON.parse(init.body), {p_owner: owner, p_fingerprint: '\\x' + deviceFingerprint,
      ...(body.action === 'list' ? {p_challenge: challenge} : {})});
    calls++;
    return Response.json(responseData, {status: dbStatus});
  }, 'subscriber-history');
  assert.equal(calls, rpc ? 1 : 0);
  assert.equal(response.status, expectedStatus);
  return response.json();
}
const beginRpc = 'journal_cloud_begin_subscriber_history';
const listRpc = 'journal_cloud_list_subscriber_backups';
assert.deepEqual(await historyCall({action: 'begin', publicKeyHex: proof.publicKeyHex}, beginRpc, challenge, 200), {challengeId: challenge});
assert.deepEqual(await historyCall(listRequest, listRpc, [{...version, internal: 'private'}], 200), {versions: [version]});
await historyCall({...listRequest, ownerId: owner}, null, null, 403);
await historyCall({...listRequest, challengeId: crypto.randomUUID()}, null, null, 403);
await historyCall({...listRequest, signatureHex: historySignature}, null, null, 403);
await historyCall(listRequest, listRpc, {code: '42501'}, 403, 403);
await historyCall(listRequest, listRpc, [{...version, bytes: 0}], 503);
console.log('Subscriber history: challenge, signed listing, metadata filtering and rejection cases passed.');

const restoreBytes = Buffer.from([9, 2, 8]);
const restoreMetadata = {bytes: restoreBytes.length, sha256: createHash('sha256').update(restoreBytes).digest('hex')};
async function subscriberDownload({change, snapshotId = snapshot, metadata = restoreMetadata, dbStatus = 200, bytes = restoreBytes,
  expectedStatus = 200, expectedPaths = 3, deviceKey = privateKey, devicePublicKey = proof.publicKeyHex, deviceFingerprint = fingerprint} = {}) {
  const signatureHex = sign('sha256', Buffer.from(JSON.stringify([
    'journal-cloud/subscriber-download/v1', audience, owner, challenge, snapshotId,
  ])), {key: deviceKey, dsaEncoding: 'ieee-p1363'}).toString('hex');
  const body = {...listRequest, publicKeyHex: devicePublicKey, action: 'download', snapshotId, signatureHex, ...change};
  const paths = [];
  const result = await handleJournalCloudPrepare(new Request(config.url, {method: 'POST',
    headers: {Authorization: 'Bearer test-session'}, body: JSON.stringify(body)}), config, async (url, init) => {
    paths.push(url.pathname);
    if (url.pathname === '/auth/v1/user') return Response.json({id: owner});
    assert.equal(init.headers.Authorization, 'Bearer ' + config.serviceRoleKey);
    if (url.pathname === '/rest/v1/rpc/journal_cloud_authorize_subscriber_download') {
      assert.deepEqual(JSON.parse(init.body), {p_owner: owner, p_fingerprint: '\\x' + deviceFingerprint,
        p_challenge: challenge, p_snapshot: snapshotId});
      return Response.json(metadata, {status: dbStatus});
    }
    assert.equal(url.pathname, '/storage/v1/object/authenticated/journal-cloud-backups/' + owner + '/' + snapshotId + '.bin');
    return new Response(bytes);
  }, 'subscriber-history');
  assert.equal(result.status, expectedStatus);
  assert.equal(paths.length, expectedPaths);
  if (result.ok) {
    assert.equal(result.headers.get('X-Journal-Snapshot-Id'), snapshotId);
    assert.equal(result.headers.get('X-Journal-SHA256'), metadata.sha256);
    assert.equal(result.headers.get('Cache-Control'), 'no-store');
    const downloaded = Buffer.from(await result.arrayBuffer());
    assert.deepEqual(downloaded, bytes);
    return downloaded;
  }
}
await subscriberDownload();
await subscriberDownload({change: {snapshotId: crypto.randomUUID()}, expectedStatus: 403, expectedPaths: 1});
await subscriberDownload({change: {signatureHex: subscriberSignature}, expectedStatus: 403, expectedPaths: 1});
await subscriberDownload({metadata: {code: '42501'}, dbStatus: 403, expectedStatus: 403, expectedPaths: 2});
await subscriberDownload({metadata: null, expectedStatus: 404, expectedPaths: 2});
await subscriberDownload({metadata: {...restoreMetadata, bytes: 2097153}, expectedStatus: 503, expectedPaths: 2});
await subscriberDownload({bytes: Buffer.from([0, 2, 8]), expectedStatus: 409});
console.log('Subscriber download: 7 signed request, access, metadata and file verification scenarios passed.');

// The native fixture uses these IDs inside its encrypted manifests as well.
const olderId = '11782d26-36db-4cb1-ac77-45c3bcff9f09';
const newerId = '11782d26-36db-4cb1-ac77-45c3bcff9f10';
const objects = new Map();
async function storeRevision(snapshotId, createdAt, archive) {
  file = archive;
  fileHash = createHash('sha256').update(file).digest('hex');
  const bytes = await uploadCase({...subscriberUpload, snapshotId});
  objects.set(snapshotId, {bytes, sha256: fileHash});
  return {snapshotId, createdAt, bytes: bytes.length};
}
const older = await storeRevision(olderId, '2026-11-29T12:00:00Z', storedArchive);
const newerArchive = newerSource ? readFileSync(newerSource) : Buffer.alloc(storedArchive.length, 0x7c);
const newer = await storeRevision(newerId, '2026-11-29T12:01:00Z', newerArchive);
assert.equal(newer.bytes, older.bytes);
assert.notEqual(objects.get(olderId).sha256, objects.get(newerId).sha256);
// The replacement installation must read versions uploaded by the original signing key.
const newPhoneListRequest = {...listRequest, publicKeyHex: replacementKeyHex,
  signatureHex: sign('sha256', Buffer.from(JSON.stringify(['journal-cloud/subscriber-history/v1', audience, owner, challenge])),
    {key: replacementKeys.privateKey, dsaEncoding: 'ieee-p1363'}).toString('hex')};
const history = await historyCall(newPhoneListRequest, listRpc, [newer, older], 200, 200, replacementFingerprint);
assert.deepEqual(history.versions, [newer, older]);
const selected = history.versions[1];
const object = objects.get(selected.snapshotId);
const restoreRequest = {snapshotId: selected.snapshotId, metadata: {bytes: selected.bytes, sha256: object.sha256},
  deviceKey: replacementKeys.privateKey, devicePublicKey: replacementKeyHex, deviceFingerprint: replacementFingerprint};
await subscriberDownload({...restoreRequest, bytes: objects.get(newerId).bytes, expectedStatus: 409});
const subscriberReceived = await subscriberDownload({...restoreRequest, bytes: object.bytes});
assert.deepEqual(subscriberReceived, storedArchive);
if (destination) writeFileSync(destination, subscriberReceived, {flag: 'wx', mode: 0o600});
console.log('Subscriber handlers restored the older of two equal-size versions and rejected a substituted newer file with simulated services.');
