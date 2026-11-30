import React, {useCallback, useRef, useState} from 'react';
import {AppState, Button, DeviceEventEmitter, TextInput, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import ThemedText from '../common/ThemedText';
import {listSubscriberBackups, type SubscriberBackup} from '../../services/journalSubscriberBackupHistory';
import {previewSubscriberBackup, restoreSubscriberNoteCopy} from '../../services/journalSubscriberBackupPreview';

export default function SubscriberBackupHistory({owner}: {owner: string}) {
  const [versions, setVersions] = useState<SubscriberBackup[] | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const historyOpened = useRef(false);
  const historyRevision = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef<symbol | null>(null);
  const [selected, setSelected] = useState<SubscriberBackup | null>(null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [reviewed, setReviewed] = useState<{title: string; date: string; recoveryCode: string} | null>(null);
  function closePreview() {
    setReviewed(null);
    setSelected(null);
    setCode('');
    setMessage('');
  }
  const load = useCallback(async () => {
    historyOpened.current = true;
    const revision = ++historyRevision.current;
    setLoadingHistory(true);
    setError(false);
    try {
      const rows = await listSubscriberBackups(owner);
      if (historyRevision.current === revision) setVersions(rows);
    } catch {
      if (historyRevision.current === revision) setError(true);
    } finally {
      if (historyRevision.current === revision) setLoadingHistory(false);
    }
  }, [owner]);

  useFocusEffect(useCallback(() => {
    let state = AppState.currentState;
    function clearSensitiveState() {
      historyRevision.current++;
      request.current = null;
      setBusy(false);
      setLoadingHistory(false);
      closePreview();
    }
    function refreshIfOpen() {
      if (historyOpened.current && state !== 'background' && state !== 'inactive') void load();
    }
    refreshIfOpen();
    const stored = DeviceEventEmitter.addListener('journalSubscriberBackupStored', (account: string) => {
      if (account === owner) refreshIfOpen();
    });
    const recovered = DeviceEventEmitter.addListener('journalSubscriberVaultRecovered', (account: string) => {
      if (account !== owner) return;
      historyOpened.current = true;
      refreshIfOpen();
    });
    const sub = AppState.addEventListener('change', next => {
      if (state === next) return;
      state = next;
      if (state === 'active') refreshIfOpen();
      else clearSensitiveState();
    });
    return () => {
      stored.remove();
      recovered.remove();
      sub.remove();
      clearSensitiveState();
    };
  }, [load, owner]));

  async function preview() {
    if (!selected || request.current) return;
    const id = Symbol();
    request.current = id;
    setBusy(true);
    setMessage('');
    const input = code;
    setCode('');
    try {
      const {records, photos, sessionNote} = await previewSubscriberBackup(owner, selected, input);
      if (request.current === id) {
        if (sessionNote) setReviewed({...sessionNote, recoveryCode: input});
        setMessage(`Backup contents · ${records} ${records === 1 ? 'entry' : 'entries'} · ${photos} ${photos === 1 ? 'photo' : 'photos'}`);
      }
    } catch {
      if (request.current === id) setMessage('Couldn’t open this backup. Check your recovery code and connection, then try again.');
    } finally {
      if (request.current === id) {request.current = null; setBusy(false);}
    }
  }

  async function restoreCopy() {
    if (!selected || !reviewed || request.current) return;
    const id = Symbol();
    request.current = id;
    setBusy(true);
    try {
      const {added} = await restoreSubscriberNoteCopy(owner, selected, reviewed.recoveryCode, () => request.current === id);
      if (request.current === id) {
        setReviewed(null);
        setMessage(added ? 'Recovered copy saved to your journal.' : 'This recovered copy is already in your journal.');
      }
    } catch {
      if (request.current === id) setMessage('Couldn’t restore this copy. Check your connection and try again.');
    } finally {
      if (request.current === id) {request.current = null; setBusy(false);}
    }
  }

  return <View>
    <ThemedText weight="semiBold">Recent cloud backups</ThemedText>
    {versions?.length === 0 && <ThemedText>No cloud backups have been saved yet.</ThemedText>}
    {versions?.map(row => <Button key={row.snapshotId} disabled={busy}
      title={new Date(row.createdAt).toLocaleString() + ' · ' + Math.ceil(row.bytes / 1024).toLocaleString() + ' KB'}
      onPress={() => {closePreview(); setSelected(row);}} />)}
    {selected && <View>
      <ThemedText weight="semiBold">Preview backup from {new Date(selected.createdAt).toLocaleString()}</ThemedText>
      {reviewed ? <>
        <ThemedText weight="semiBold">{reviewed.title}</ThemedText>
        <ThemedText>{reviewed.date}</ThemedText>
        <Button title="Restore as a separate note" disabled={busy} onPress={restoreCopy} />
      </> : <>
        <TextInput accessibilityLabel="Backup recovery code" placeholder="Enter your saved recovery code" secureTextEntry
          autoCapitalize="none" autoCorrect={false} editable={!busy} value={code} onChangeText={setCode} />
        <Button title="Preview backup" disabled={busy || !/^[0-9a-f]{64}$/i.test(code.replace(/[\s-]/g, ''))} onPress={preview} />
      </>}
      {Boolean(message) && <ThemedText accessibilityLiveRegion="polite">{message}</ThemedText>}
      <Button title="Close preview" onPress={closePreview} disabled={busy} />
    </View>}
    {error && <ThemedText>Couldn’t load your backups. Check your connection and use a phone enrolled with Journal Cloud.</ThemedText>}
    <Button title={loadingHistory ? 'Loading backups…' : versions ? 'Refresh backups' : 'View recent backups'} onPress={load} disabled={loadingHistory || busy} />
  </View>;
}
