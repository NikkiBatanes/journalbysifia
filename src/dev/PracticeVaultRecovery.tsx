import React, {useRef, useState} from 'react';
import {Button, Text, TextInput, View} from 'react-native';
import {v4 as uuid} from 'uuid';

type Packet = {vaultId: string; wrapped: string; fingerprint: string; entry?: string};
type Step = 'firstBackup' | 'firstHistory' | 'firstRestore' | 'firstRegistered' | 'backupPhoto' | 'restorePhoto' | 'photoDone' | 'replaceDevice' | 'choose' | 'show' | 'confirm' | 'transfer' | 'recover' | 'done' | 'cloudSaved' | 'opened';

function recoveryModule() {
  return require('../native/NativeJournalArchiveCrypto').default as
    typeof import('../native/NativeJournalArchiveCrypto').default;
}

function hostedPracticeModule() {
  return require('./prepareSignedPractice') as typeof import('./prepareSignedPractice');
}

export async function createPracticeVault() {
  const vaultId = uuid().replace(/-/g, '');
  const {code, wrapped, fingerprint, entry} = JSON.parse(
    await recoveryModule().practiceVaultRecovery(vaultId, '', '', true),
  );
  return {code: code as string, packet: {vaultId, wrapped, fingerprint, entry} as Packet};
}

export async function verifyPracticeVault(packetText: string, input: string) {
  const failure = 'Check the recovery code and the practice vault details.';
  if (packetText.length > 768) throw new Error(failure);
  let packet: Packet;
  try { packet = JSON.parse(packetText); } catch { throw new Error(failure); }
  const code = input.replace(/[-\s]/g, '').toLowerCase();
  if (!packet || !/^[a-f0-9]{32}$/.test(packet.vaultId) || !/^[a-f0-9]{146}$/.test(packet.wrapped) ||
      !/^[a-f0-9]{64}$/.test(packet.fingerprint) || !/^[a-f0-9]{64}$/.test(code)) throw new Error(failure);
  const actual = await recoveryModule().practiceVaultRecovery(packet.vaultId, code, packet.wrapped, false);
  if (actual !== packet.fingerprint) throw new Error(failure);
  return {packet, code};
}

// A single OS-protected record atomically replaces the last synthetic import.
// Both the original recovery code and decrypted note are omitted from this record.
const service = 'app.journal.sifia.debug.recovered-practice-entry.v1';
const deviceStore = () => require('react-native-keychain') as typeof import('react-native-keychain');

export async function importPracticeEntry(packetText: string, input: string) {
  const {packet, code} = await verifyPracticeVault(packetText, input);
  if (packet.entry === undefined) return false; // Key-only packets from the first rehearsal.
  if (!/^[a-f0-9]{190}$/.test(packet.entry)) throw new Error('Invalid encrypted practice entry');
  const {wrapped, localSecret} = JSON.parse(await recoveryModule().openPracticeVaultEntry(
    packet.vaultId, code, packet.wrapped, packet.entry, true,
  ));
  const store = deviceStore();
  const saved = await store.setGenericPassword('practice-entry',
    JSON.stringify({vaultId: packet.vaultId, wrapped, localSecret, entry: packet.entry}),
    {service, cloudSync: false, accessible: store.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      securityLevel: store.SECURITY_LEVEL.SECURE_SOFTWARE});
  if (!saved) throw new Error('Could not save the protected practice entry');
  return true;
}

export async function reopenPracticeEntry(): Promise<string> {
  const saved = await deviceStore().getGenericPassword({service, cloudSync: false});
  if (!saved || saved.username !== 'practice-entry') throw new Error('Practice entry unavailable');
  const {vaultId, localSecret, wrapped, entry} = JSON.parse(saved.password);
  return recoveryModule().openPracticeVaultEntry(vaultId, localSecret, wrapped, entry, false);
}

export default function PracticeVaultRecovery() {
  const [step, setStep] = useState<Step>('choose');
  const [code, setCode] = useState('');
  const [packet, setPacket] = useState('');
  const [error, setError] = useState('');
  const [entryText, setEntryText] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [hosted, setHosted] = useState(false);
  const [firstDevice, setFirstDevice] = useState(false);
  const [owner, setOwner] = useState('');

  const [versions, setVersions] = useState<import('./prepareSignedPractice').PracticeBackupVersion[]>([]);
  const [selected, setSelected] = useState<import('./prepareSignedPractice').PracticeBackupVersion>();

  function reset(next: Step) {
    setVersions([]); setSelected(undefined);
    setCode(''); setPacket(''); setEntryText(''); setError(''); setStep(next); setOwner('');
  }

  async function openFirstHistory() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    reset('firstHistory');
    try {
      setVersions(await hostedPracticeModule().listPracticeBackups(true));
    } catch {
      setError('Could not load backups. Check your connection and sign in on the registered practice phone, then retry.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function backUpFirstPhone(resume: boolean) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const service = hostedPracticeModule();
      if (resume) await service.resumeFirstPhonePracticeUpload();
      else await service.uploadVaultPracticePhoto(uuid(), code, true);
      reset('photoDone');
      setEntryText('Your practice backup was verified and saved.');
    } catch (cause) {
      setError(cause instanceof Error && cause.message.includes('no interrupted practice upload')
        ? 'There is no upload to resume on this phone.'
        : 'Backup could not be confirmed. Check your connection and saved code. If an upload started, choose Resume interrupted upload.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function submit(reopening = false, useCloud = hosted, first = firstDevice) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      if (reopening) {
        const entry = await reopenPracticeEntry();
        setEntryText(entry); setStep('opened');
      } else if (step === 'firstRestore' && selected) {
        await hostedPracticeModule().recoverVaultPracticePhoto(selected.snapshotId, code, true);
        reset('photoDone');
        setEntryText('The selected journal entry and photo were restored and reopened.');
      } else if (step === 'choose') {
        if (useCloud) {
          const service = hostedPracticeModule();
          const created = first ? await service.startFirstDeviceSetup(uuid()) : await service.createHostedPracticeVault(uuid());
          setHosted(true); setFirstDevice(first);
          setOwner(created.owner); setCode(created.code); setPacket(JSON.stringify(created.wrapper));
          if (first && !created.code) {setStep('confirm'); return;}
        } else {
          const created = await createPracticeVault();
          setHosted(false); setFirstDevice(false);
          setCode(created.code); setPacket(JSON.stringify(created.packet));
        }
        setStep('show');
      } else if (step === 'confirm') {
        if (first) {
          await hostedPracticeModule().finishFirstDeviceSetup(owner, JSON.parse(packet), code);
          reset('firstRegistered');
        } else if (useCloud) {
          const {saveHostedPracticeVault} = hostedPracticeModule();
          await saveHostedPracticeVault(owner, JSON.parse(packet), code);
          reset('cloudSaved');
        } else {
          await verifyPracticeVault(packet, code);
          setCode(''); setStep('transfer');
        }
      } else if (step === 'backupPhoto' || step === 'restorePhoto') {
        const practice = hostedPracticeModule();
        if (step === 'backupPhoto') {
          const backup = await practice.uploadVaultPracticePhoto(uuid(), code);
          reset('photoDone'); setEntryText('Practice photo backed up. Snapshot ID: ' + backup.snapshotId);
        } else {
          await practice.recoverVaultPracticePhoto('latest', code);
          reset('photoDone'); setEntryText('The latest practice photo backup reopened on this device.');
        }
      } else if (step === 'replaceDevice') {
        await hostedPracticeModule().recoverPracticeVaultAfterDeviceLoss(code);
        reset('done');
      } else if (useCloud) {
        const {recoverHostedPracticeVault} = hostedPracticeModule();
        await recoverHostedPracticeVault(code);
        reset('done');
      } else {
        const saved = await importPracticeEntry(packet, code);
        reset('done');
        if (saved) setEntryText('Your practice entry is saved on this device.');
      }
    } catch (cause) {
      if (step === 'firstRestore') setError('Could not restore this backup. Check the saved vault code and your connection, then retry.');
      else if (first) setError(cause instanceof Error && /^(First-device|Reopen the saved|Check your saved|Use the designated)/.test(cause.message) ? (cause.message.startsWith('Use the designated') ? 'Sign in to the first-device rehearsal account before starting.' : cause.message) : 'Could not confirm first-phone setup. Check the test account and saved code.');
      else if (useCloud && cause instanceof Error && /^(Check the test device enrollment|Another practice vault is already saved|No practice vault has been saved)/.test(cause.message)) {
        setError(cause.message);
      } else setError(reopening ? 'No readable practice entry was found on this device.' : step === 'choose' ? 'The practice vault could not be created.' : 'Check the recovery code and the practice vault details.');
    } finally {
      running.current = false; setBusy(false);
    }
  }

  return <View>
    <Text accessibilityRole="header">Practice recovering a vault key</Text>
    {(step === 'choose' || step === 'firstRegistered') && <>
      <Button title="Back up on this first phone" disabled={busy} onPress={() => reset('firstBackup')} />
      <Button title="Restore a backup on this first phone" disabled={busy} onPress={openFirstHistory} />
    </>}
    {step === 'firstBackup' && <>
      <Text>Enter your vault recovery code to back up the practice entry and photo.</Text>
      <TextInput accessibilityLabel="Saved vault recovery code" secureTextEntry autoCorrect={false} autoCapitalize="none"
        maxLength={100} value={code} onChangeText={setCode} />
      <Button title="Back up entry and photo" disabled={busy || !code.trim()} onPress={() => backUpFirstPhone(false)} />
      <Button title="Resume interrupted upload" disabled={busy} onPress={() => backUpFirstPhone(true)} />
    </>}
    {step === 'firstHistory' && <>
      {busy && <Text>Loading backups…</Text>}
      {!busy && !error && <Text>{versions.length ? 'Choose a backup to restore.' : 'No verified backups yet.'}</Text>}
      {versions.map(version => <Button key={version.snapshotId}
        title={new Date(version.createdAt).toLocaleString() + ' · ' + version.bytes + ' bytes'}
        onPress={() => {setSelected(version); setStep('firstRestore');}} />)}
      {!busy && <Button title="Refresh backups" onPress={openFirstHistory} />}
    </>}
    {step === 'firstRestore' && selected && <>
      <Text>Restore the backup from {new Date(selected.createdAt).toLocaleString()}.</Text>
      <TextInput accessibilityLabel="Saved vault recovery code" secureTextEntry autoCorrect={false} autoCapitalize="none"
        maxLength={100} value={code} onChangeText={setCode} />
      <Button title="Restore this backup" disabled={busy || !code.trim()} onPress={() => submit()} />
      <Button title="Choose another backup" disabled={busy} onPress={openFirstHistory} />
    </>}
    {step === 'choose' && <>
      <Button title="Set up the first practice phone" disabled={busy} onPress={() => submit(false, true, true)} />
      <Button title="Create a practice vault" disabled={busy} onPress={() => submit(false, false, false)} />
      <Button title="Reopen last practice entry" disabled={busy} onPress={() => submit(true)} />
      <Button title="Recover on this device" disabled={busy} onPress={() => {setHosted(false); reset('recover');}} />
      <Button title="Back up a sample photo with my vault code" disabled={busy} onPress={() => {setHosted(true); reset('backupPhoto');}} />
      <Button title="Restore latest photo with my vault code" disabled={busy} onPress={() => {setHosted(true); reset('restorePhoto');}} />
      <Button title="Create cloud practice vault" disabled={busy} onPress={() => submit(false, true, false)} />
      <Button title="Recover after losing my practice phone" disabled={busy} onPress={() => {setHosted(true); reset('replaceDevice');}} />
      <Button title="Recover cloud practice vault" disabled={busy} onPress={() => {setHosted(true); reset('recover');}} />
    </>}
    {step === 'show' && <>
      <Text>Save this practice recovery code privately. You’ll enter it again on the next screen.</Text>
      <Text selectable>{code.match(/.{1,4}/g)?.join('-')}</Text>
      <Button title="I saved my code" onPress={() => {setCode(''); setStep('confirm');}} />
    </>}
    {step === 'recover' && !hosted && <TextInput accessibilityLabel="Practice vault details" placeholder="Paste practice vault details"
      multiline maxLength={768} autoCorrect={false} autoCapitalize="none" value={packet} onChangeText={setPacket} />}
    {(step === 'confirm' || step === 'recover' || step === 'replaceDevice' || step === 'backupPhoto' || step === 'restorePhoto') && <>
      <Text>{step === 'confirm' ? 'Enter your saved code to confirm it.' : 'Enter the code you saved on the first device.'}</Text>
      <TextInput accessibilityLabel="Saved vault recovery code" secureTextEntry autoCorrect={false} autoCapitalize="none"
        maxLength={100} value={code} onChangeText={setCode} />
      <Button title={step === 'confirm' ? 'Confirm saved code' : step === 'backupPhoto' ? 'Back up sample photo' : step === 'restorePhoto' ? 'Restore sample photo' : 'Recover practice vault key'} disabled={busy || !code || (!hosted && !packet)} onPress={() => submit()} />
    </>}
    {step === 'transfer' && <>
      <Text>Code confirmed. On the other practice device, choose Recover on this device and paste these vault details.</Text>
      <Text selectable>{packet}</Text>
    </>}
    {step === 'cloudSaved' && <Text accessibilityLiveRegion="polite">Practice vault key saved. On your other enrolled device, choose Recover cloud practice vault and enter your saved code.</Text>}
    {step === 'firstRegistered' && <Text accessibilityLiveRegion="polite">First phone registered and recovery code confirmed.</Text>}
    {step === 'done' && <Text accessibilityLiveRegion="polite">The vault key was recovered and verified on this device.</Text>}
    {!!entryText && <Text accessibilityLiveRegion="polite">{entryText}</Text>}
    {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
    {step !== 'choose' && <Button title="Close vault practice" disabled={busy} onPress={() => {setFirstDevice(false); reset('choose');}} />}
  </View>;
}
