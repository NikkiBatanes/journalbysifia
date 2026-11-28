import type {PracticeBackupVersion} from './prepareSignedPractice';
import {v4 as uuid} from 'uuid';
import React, {useRef, useState} from 'react';
import PracticeVaultRecovery from './PracticeVaultRecovery';
import {Button, Text, TextInput, View} from 'react-native';
type Practice = typeof import('./journalCloudPracticeStorage');
const practice = (): Practice => require('./journalCloudPracticeStorage');

export default function JournalCloudPractice({newCode}: {newCode: () => string}) {
  const [sample, setSample] = useState<Awaited<ReturnType<Practice['preparePractice']>> & {snapshotId: string}>();
  const [pairing, setPairing] = useState(false);
  const [pairingInput, setPairingInput] = useState('');
  const [code, setCode] = useState('');
  const [snapshotId, setSnapshotId] = useState('');
  const [versions, setVersions] = useState<PracticeBackupVersion[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const normalized = code.replace(/[-\s]/g, '').toLowerCase();

  async function run(operation: () => Promise<string>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      setMessage(await operation());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The cloud test could not finish.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <View>
    <Text accessibilityRole="header">Cloud recovery practice</Text>
    <Text>Use the same test account on both installations. Keep the recovery code for the second installation.</Text>
    <PracticeVaultRecovery />
    <Button title={pairing ? 'Close device pairing' : 'Pair a practice device'} disabled={busy}
      onPress={() => {setPairing(!pairing); setMessage(''); setPairingInput('');}} />
    {pairing && <>
      <Text>1. On the new device, show its pairing key. Copy it directly to the trusted device.</Text>
      <Button title="Show my public pairing key" disabled={busy} onPress={() => run(async () =>
        (await import('./prepareSignedPractice')).getPracticePairingKey())} />
      <Text>2. On the trusted device, paste the key from your new device and tap Approve. Copy the approval back to the new device.</Text>
      <TextInput accessibilityLabel="Practice pairing key or approval" placeholder="Paste pairing key or approval"
        autoCapitalize="none" autoCorrect={false} maxLength={1024} value={pairingInput} onChangeText={setPairingInput} />
      <Button title="Approve this device key" disabled={busy || !pairingInput.trim()} onPress={() => run(async () =>
        (await import('./prepareSignedPractice')).approvePracticeDevice(pairingInput.trim()))} />
      <Text>3. On the new device, paste the approval and tap Finish before the two-minute window closes.</Text>
      <Button title="Finish pairing" disabled={busy || !pairingInput.trim()} onPress={() => run(async () => {
        await (await import('./prepareSignedPractice')).acceptPracticeApproval(pairingInput.trim());
        setPairingInput('');
        return 'This practice device is enrolled.';
      })} />
      {!!message && <Text selectable accessibilityLiveRegion="polite">{message}</Text>}
    </>}
    <Button title="Prepare a practice entry" disabled={busy || !!sample} onPress={() => run(async () => {
      const secret = newCode();
      const prepared = await practice().preparePractice(secret.replace(/-/g, ''));
      setCode(secret);
      setSample({...prepared, snapshotId: uuid()});
      return 'Copy the recovery code before uploading.';
    })} />
    <TextInput accessibilityLabel="Practice recovery code" placeholder="Recovery code"
      autoCapitalize="none" autoCorrect={false} editable={!busy && !sample} value={code}
      onChangeText={setCode} />
    {sample && <>
      <Text selectable>Recovery code: {code}</Text>
      <Text selectable>Snapshot ID: {sample.snapshotId}</Text>
      <Text selectable>Source entry: {sample.entry}</Text>
      <Button title="Show test device fingerprint" disabled={busy} onPress={() => run(async () =>
        'Test device fingerprint: ' + await (await import('./prepareSignedPractice')).practiceFingerprint(sample))} />
      <Button title="Test signed backup reservation" disabled={busy} onPress={() => run(async () => {
        const size = await (await import('./prepareSignedPractice')).reservePracticeSnapshot(sample);
        return 'Reservation confirmed for ' + size + ' encrypted bytes.';
      })} />
      <Button title="Test signed file upload" disabled={busy} onPress={() => run(async () => {
        const size = await (await import('./prepareSignedPractice')).uploadSignedPracticeSnapshot(sample);
        return 'Storage verified ' + size + ' encrypted bytes.';
      })} />
      <Button title="Upload encrypted practice entry" disabled={busy} onPress={() => run(async () => {
        await practice().uploadPractice(sample);
        return 'Upload verified. Open recovery practice on the second installation.';
      })} />
    </>}
    <Button title="Resume interrupted practice upload" disabled={busy} onPress={() => run(async () => {
      const size = await (await import('./prepareSignedPractice')).uploadSignedPracticeSnapshot();
      return 'Storage verified ' + size + ' encrypted bytes.';
    })} />
    {!sample && <Button title="Recover practice entry from cloud" disabled={busy || !/^[a-f0-9]{32}$/.test(normalized)}
      onPress={() => run(async () => 'Recovered and reopened entry: ' + await practice().recoverPractice(normalized))} />}
    {!sample && <Button title="Show recent practice backups" disabled={busy} onPress={() => run(async () => {
      setVersions([]);
      const available = await (await import('./prepareSignedPractice')).listPracticeBackups();
      setVersions(available);
      return available.length ? 'Choose a backup below to restore it with your code.' : 'No practice backups found.';
    })} />}
    {!sample && versions.map(version => <Button key={version.snapshotId} disabled={busy}
      title={new Date(version.createdAt).toLocaleString() + ' · ' + version.bytes + ' bytes' +
        (version.lastRestoreCheckedHere ? ' · Last restore verified on this device' : '')}
      onPress={() => {setSnapshotId(version.snapshotId); setMessage('Backup selected. Enter your recovery code and tap Restore selected practice backup.');}} />)}
    {!sample && <TextInput accessibilityLabel="Practice snapshot ID" placeholder="Optional snapshot ID for an older backup"
      autoCapitalize="none" autoCorrect={false} editable={!busy} value={snapshotId} onChangeText={setSnapshotId} />}
    <Button title={sample || snapshotId.trim() ? "Restore selected practice backup" : "Restore latest practice backup"} disabled={busy || !/^[a-f0-9]{32}$/.test(normalized)}
      onPress={() => run(async () => {
        const signed = await import('./prepareSignedPractice');
        const entry = await signed.recoverSignedPracticeSnapshot(sample?.snapshotId ?? (snapshotId.trim() || 'latest'), normalized);
        setVersions([]); // Refresh history on request after the newly verified restore.
        return 'Recovered and reopened signed entry: ' + entry;
      })} />
    {!pairing && !!message && <Text selectable accessibilityLiveRegion="polite">{message}</Text>}
  </View>;
}
