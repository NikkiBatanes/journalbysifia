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
        if (selection) setCode('');
        const status = await uploadSubscriberBackup(owner, selection);
        if (mounted.current) {
          if (selection) setSelected(null);
          if (status === 'too_large') {
            setMessage('This encrypted note is larger than the 2 MiB cloud backup limit.' + (localBackupAvailable
              ? ' To keep a local copy, open More → Account & Data and tap Save encrypted backup.'
              : ' Choose a smaller note to back up.'));
            return;
          }
          if (selection) setNotes(null);
          const messages = {
            empty: 'There is no pending backup on this phone.',
            queued: 'Session Note saved on this phone for upload. Journal will retry when you reopen it or reconnect.',
            stored: selection ? 'Session Note backed up. See Recent cloud backups for this version.' :
              'Pending backups confirmed. See Recent cloud backups.',
          };
          setMessage(messages[status]);
        }
      }
    } catch {
      const messages = {
        list: 'Couldn’t read the Session Notes on this phone.',
        upload: 'Couldn’t confirm this backup. Check your recovery code and try again.',
        retry: 'Couldn’t confirm pending backups. Tap Retry pending backup when you’re connected.',
      };
      if (mounted.current) setMessage(messages[action]);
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
