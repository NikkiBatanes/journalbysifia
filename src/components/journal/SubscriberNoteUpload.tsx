import React, {useEffect, useRef, useState} from 'react';
import {Button, TextInput, View} from 'react-native';
import ThemedText from '../common/ThemedText';
import {localBackupAvailable} from '../../services/localBackupReminder';
import type {Note} from '../../services/journalSavedSessionNoteSnapshot';
import {uploadSubscriberBackup} from '../../services/journalSubscriberBackupUpload';

export default function SubscriberNoteUpload({owner}: {owner: string}) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [selected, setSelected] = useState<Note | null>(null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {mounted.current = false;};
  }, []);

  async function perform(action: 'list' | 'upload' | 'retry') {
    if (running.current || (action === 'upload' && !selected)) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'list') {
        const {listSavedSessionNotes}: typeof import('../../services/journalSavedSessionNoteSnapshot') =
          require('../../services/journalSavedSessionNoteSnapshot');
        const available = await listSavedSessionNotes();
        if (mounted.current) setNotes(available);
      } else {
        const selection = action === 'upload' && selected ? {note: selected, code} : undefined;
        setCode('');
        const status = await uploadSubscriberBackup(owner, selection);
        if (mounted.current) {
          setSelected(null);
          if (status === 'too_large') {
            setMessage('This encrypted note is larger than the 2 MiB cloud backup limit.' + (localBackupAvailable
              ? ' To keep a local copy, open More → Account & Data and tap Save encrypted backup.'
              : ' Choose a smaller note to back up.'));
            return;
          }
          setNotes(null);
          setMessage(status === 'empty' ? 'There is no pending backup on this phone.' :
            'Session Note backed up. Open or refresh Recent cloud backups to see it.');
        }
      }
    } catch {
      if (mounted.current) setMessage(action === 'list' ? 'Couldn’t read the Session Notes on this phone.' :
        'Backup unconfirmed. Journal retries a pending backup when you reopen the app or reconnect. You can also tap Retry pending backup. If nothing is pending, check your recovery code.');
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <View>
    <ThemedText weight="semiBold">Back up a Session Note</ThemedText>
    <ThemedText>Choose one local note and its photos. Each encrypted backup can be up to 2 MiB.</ThemedText>
    {!selected && <Button title="Choose a Session Note" disabled={busy} onPress={() => perform('list')} />}
    {!selected && notes?.length === 0 && <ThemedText>No local Session Notes are available on this phone.</ThemedText>}
    {!selected && notes?.map(note => <Button key={note.selected_date + '/' + note.id}
      title={(note.title || 'Session Note') + ' · ' + note.selected_date} disabled={busy}
      onPress={() => {setSelected(note); setMessage('');}} />)}
    {selected && <>
      <ThemedText>{(selected.title || 'Session Note') + ' · ' + selected.selected_date}</ThemedText>
      <TextInput accessibilityLabel="Recovery code for upload" placeholder="Enter your saved recovery code"
        autoCapitalize="none" autoCorrect={false} secureTextEntry editable={!busy} value={code} onChangeText={setCode} />
      <Button title="Back up selected note" disabled={busy || !/^[a-f0-9]{64}$/i.test(code.replace(/[\s-]/g, ''))}
        onPress={() => perform('upload')} />
      <Button title="Choose another note" disabled={busy} onPress={() => {setSelected(null); setCode('');}} />
    </>}
    <Button title="Retry pending backup" disabled={busy} onPress={() => perform('retry')} />
    {busy && <ThemedText accessibilityLiveRegion="polite">Working…</ThemedText>}
    {Boolean(message) && <ThemedText accessibilityLiveRegion="polite">{message}</ThemedText>}
  </View>;
}
