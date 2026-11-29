import React, {useEffect, useRef, useState} from 'react';
import {Button, View} from 'react-native';
import ThemedText from '../common/ThemedText';
import {listSubscriberBackups, type SubscriberBackup} from '../../services/journalSubscriberBackupHistory';

export default function SubscriberBackupHistory({owner}: {owner: string}) {
  const [versions, setVersions] = useState<SubscriberBackup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef<symbol | null>(null);
  useEffect(() => () => {request.current = null;}, [owner]);

  async function load() {
    if (request.current) return;
    const id = Symbol();
    request.current = id;
    setBusy(true);
    setError(false);
    setVersions(null);
    try {
      const rows = await listSubscriberBackups(owner);
      if (request.current === id) setVersions(rows);
    } catch {
      if (request.current === id) setError(true);
    } finally {
      if (request.current === id) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return <View>
    <ThemedText weight="semiBold">Recent cloud backups</ThemedText>
    {versions?.length === 0 && <ThemedText>No cloud backups have been saved yet.</ThemedText>}
    {versions?.map(row => <ThemedText key={row.snapshotId}>
      {new Date(row.createdAt).toLocaleString()} · {Math.ceil(row.bytes / 1024).toLocaleString()} KB
    </ThemedText>)}
    {error && <ThemedText>Couldn’t load your backups. Check your connection and use a phone enrolled with Journal Cloud.</ThemedText>}
    <Button title={busy ? 'Loading backups…' : versions ? 'Refresh backups' : 'View recent backups'} onPress={load} disabled={busy} />
  </View>;
}
