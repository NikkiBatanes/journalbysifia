import React, {useRef, useState} from 'react';
import {Button, StyleSheet, TextInput, View} from 'react-native';
import ThemedText from '../common/ThemedText';
import {Colors} from '../../theme/colors';

type Version = {snapshotId: string; createdAt: string};
type Preview = {title: string; date: string; photos: number};
type Destination = 'original' | 'copy';
type Props = {
  list: () => Promise<Version[]>;
  preview: (id: string, code: string) => Promise<Preview>;
  restore: (id: string, code: string, destination: Destination) => Promise<{added: boolean; localConflict?: boolean}>;
};

export default function SessionNoteBackupHistory({list, preview, restore}: Props) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<Version>();
  const [note, setNote] = useState<Preview>();
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  async function run(action: () => Promise<void>, failure: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch {
      setMessage(failure);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function clearSelection() {
    setSelected(undefined);
    setNote(undefined);
    setCode('');
    setMessage('');
  }

  function add(destination: Destination) {
    if (!selected || !note) return;
    return run(async () => {
      const {added, localConflict} = await restore(selected.snapshotId, code, destination);
      clearSelection();
      setVersions(null);
      const title = note.title;
      if (localConflict) {
        setMessage('The copy on this phone differs from the backup. Journal kept your local changes.');
      } else {
        setMessage(added ? 'Restored “' + title + '” to your journal.' : '“' + title + '” is already in your journal.');
      }
    }, destination === 'original'
      ? 'Couldn’t add this note. If you edited or deleted the original, choose Restore as a separate note.'
      : 'Couldn’t restore the copy. Check your connection and try again.');
  }

  return <View style={styles.card}>
    <ThemedText weight="semiBold" style={styles.heading}>Session Note backup history</ThemedText>
    {versions === null && <Button title="View recent backups" disabled={busy} onPress={() => run(async () => {
      const items = await list();
      setVersions([...items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
    }, 'Couldn’t load your backups. Check your connection and try again.')} />}
    {versions !== null && !selected && <>
      <ThemedText>{versions.length ? 'Choose a backup to preview.' : 'No backups are available yet.'}</ThemedText>
      {versions.map((item, index) => <Button key={item.snapshotId}
        title={new Date(item.createdAt).toLocaleString() + (index === 0 ? ' · Latest' : '')}
        onPress={() => {clearSelection(); setSelected(item);}} />)}
      <Button title="Close history" onPress={() => {clearSelection(); setVersions(null);}} />
    </>}
    {selected && <>
      <ThemedText>Backed up {new Date(selected.createdAt).toLocaleString()}</ThemedText>
      {note ? <>
        <ThemedText weight="semiBold">{note.title}</ThemedText>
        <ThemedText>{note.date} · {note.photos} {note.photos === 1 ? 'photo' : 'photos'}</ThemedText>
        <ThemedText>Choose a separate copy to keep your current version.</ThemedText>
        <Button title="Restore as a separate note" disabled={busy} onPress={() => add('copy')} />
        <Button title="Add missing note to this journal" disabled={busy} onPress={() => add('original')} />
      </> : <>
        <ThemedText>Enter your vault recovery code to preview this version on your device.</ThemedText>
        <TextInput value={code} onChangeText={setCode} accessibilityLabel="Backup recovery code"
          placeholder="Vault recovery code" editable={!busy} secureTextEntry autoCapitalize="none"
          autoCorrect={false} maxLength={100} style={styles.input} />
        <Button title="Preview backup" disabled={busy || !code.trim()} onPress={() => run(async () => {
          setNote(await preview(selected.snapshotId, code));
        }, 'Couldn’t open this backup. Check your recovery code and connection, then try again.')} />
      </>}
      <Button title="Back to versions" disabled={busy} onPress={clearSelection} />
    </>}
    {busy && <ThemedText accessibilityLiveRegion="polite">Opening your vault…</ThemedText>}
    {!!message && <ThemedText accessibilityLiveRegion="polite">{message}</ThemedText>}
  </View>;
}

const styles = StyleSheet.create({
  card: {marginVertical: 16, padding: 16, gap: 8, borderRadius: 16, borderWidth: 1,
    borderColor: Colors.lightBorder, backgroundColor: Colors.hopeWhite},
  heading: {fontSize: 18, color: Colors.text},
  input: {minHeight: 44, paddingHorizontal: 12, borderWidth: 1, borderRadius: 8,
    borderColor: Colors.lightBorder, color: Colors.text},
});
