import React, {useEffect, useRef, useState} from 'react';
import {Button, Text, TextInput, View} from 'react-native';
import type {Note} from './checkSavedSessionNote';

function NewSessionNoteBackup({owner}: {owner: string}) {
  const [enabled, setEnabled] = useState<boolean>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const running = useRef(false);
  useEffect(() => {
    let mounted = true;
    import('./savedNoteEditQueue').then(q => q.newNoteConsent(owner))
      .then(value => {if (mounted) setEnabled(Boolean(value));})
      .catch(() => {if (mounted) setMessage('Reopen Journal Cloud to check your backup setting.');});
    return () => {mounted = false;};
  }, [owner]);

  async function change() {
    if (running.current || enabled === undefined) return;
    running.current = true;
    setBusy(true);
    try {
      const service = await import('./checkSavedSessionNote');
      await service.setAutomaticNewNotes(owner, enabled ? undefined : code);
      setEnabled(!enabled);
      setMessage(enabled ? 'Automatic backup for new notes is off.' : 'New Session Notes and their photos will be backed up when you save on this phone.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update the backup setting.');
    } finally {
      setCode('');
      running.current = false;
      setBusy(false);
    }
  }

  return <View>
    {enabled === false && <>
      <Text>Enter the practice vault recovery code once to back up new Session Notes and their photos from this phone.</Text>
      <TextInput accessibilityLabel="New notes recovery code" placeholder="Vault recovery code" value={code}
        onChangeText={setCode} secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={100} />
    </>}
    <Button title={enabled ? 'Turn off automatic backup for new notes' : 'Back up new Session Notes automatically'}
      disabled={busy || enabled === undefined || (!enabled && !code.trim())} onPress={change} />
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
  </View>;
}

export default function SavedSessionNoteVaultCheck({owner, paired = false, editQueue = false}: {owner: string; paired?: boolean; editQueue?: boolean}) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [selection, setSelection] = useState<Note>();
  const [watch, setWatch] = useState<{watched: boolean; queued: boolean; revision?: string}>();
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  function close() {
    setWatch(undefined); setSelection(undefined); setNotes(null); setCode('');
  }

  async function run(operation: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      await operation();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not verify the backup.');
    } finally {
      setCode('');
      setBusy(false);
      running.current = false;
    }
  }

  async function pickNote() {
    const available = await (await import('./checkSavedSessionNote')).listSavedSessionNotes();
    setNotes(available);
    if (!available.length) setMessage('Save a local Session Note and try again.');
  }

  async function verify() {
    const service = await import('./checkSavedSessionNote');
    if (selection && paired) {
      await service.uploadSavedPracticeSessionNote(owner, selection, code, watch?.revision);
      setMessage('Backup saved. Open recent backups on the receiving phone to preview it.');
    } else if (selection) {
      const count = await service.checkSavedSessionNote(owner, selection, code);
      setMessage(`Verified your saved Session Note and ${count} ${count === 1 ? 'photo' : 'photos'} on this device.`);
    }
    close();
  }

  const picking = notes !== null;
  return <View>
    {!picking && <>
      {paired && editQueue && <NewSessionNoteBackup key={owner} owner={owner} />}
      <Button title={paired ? 'Choose a test note to upload' : 'Test a saved Session Note backup'} disabled={busy} onPress={() => run(pickNote)} />
      {paired && <>
        <Button title="Resume interrupted practice upload" disabled={busy} onPress={() => run(async () => {
          await (await import('./prepareSignedPractice')).uploadSignedPracticeSnapshot();
          setMessage('Upload confirmed. Open backup history to see the saved backup.');
        })} />
      </>}
    </>}
    {!selection && notes?.map(note => <Button key={note.selected_date + note.id}
      title={note.selected_date + ' · ' + (note.title || 'Session Note')} disabled={busy} onPress={() => run(async () => {
        const state = editQueue ? await (await import('./savedNoteEditQueue')).savedNoteEditStatus(owner, note) : undefined;
        setSelection(note); setWatch(state);
      })} />)}
    {selection && <>
      <Text>{paired ? 'This uploads the selected note and its photos to the shared test account. Choose a test note only. The encrypted backup must fit within 2 MiB.'
        : 'This checks the encrypted backup on this device.'}</Text>
      {selection && watch && <>
        <Text>{watch.queued ? 'Edit queued on this device.'
          : watch.watched ? 'Future saved edits to this note will be queued on this device.'
          : 'Choose this note to queue its future edits on this device.'}</Text>
        <Button title={watch.watched ? 'Stop queuing edits to this note' : 'Queue future edits to this note'} disabled={busy}
          onPress={() => run(async () => {
            const service = await import('./savedNoteEditQueue');
            const removed = await service.setSavedNoteWatch(owner, selection, !watch.watched);
            if (watch.watched) await (await import('./checkSavedSessionNote')).forgetAutomaticSavedNote(owner, selection, removed);
            setWatch(await service.savedNoteEditStatus(owner, selection));
          })} />
      </>}
      <TextInput accessibilityLabel="Vault recovery code" placeholder="Vault recovery code" value={code}
        onChangeText={setCode} secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={100} />
      {paired && watch?.watched && selection && <Button title="Back up edits automatically on this phone"
        disabled={busy || !code.trim()} onPress={() => run(async () => {
          const service = await import('./checkSavedSessionNote');
          await service.enableAutomaticSavedNote(owner, selection, code);
          setCode('');
          await service.resumeAutomaticSavedNote(owner);
          setWatch(await (await import('./savedNoteEditQueue')).savedNoteEditStatus(owner, selection));
          setMessage('Automatic backup is on for this note. Stop queuing edits to turn it off.');
        })} />}
      <Button title={paired ? 'Upload selected test note and photos' : 'Verify selected note'}
        disabled={busy || !code.trim()} onPress={() => run(() => verify())} />
    </>}
    {picking && <Button title="Close selection" disabled={busy} onPress={() => {close(); setMessage('');}} />}
    {!!message && <Text selectable accessibilityLiveRegion="polite">{message}</Text>}
  </View>;
}
