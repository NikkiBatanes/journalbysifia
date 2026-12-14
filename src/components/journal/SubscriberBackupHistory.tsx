import React, {useCallback, useRef, useState} from 'react';
import {AppState, Button, DeviceEventEmitter, TextInput, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import SubscriberFirstPhone from './SubscriberFirstPhone';
import ThemedText from '../common/ThemedText';
import {deleteSubscriberBackup, listSubscriberBackups, type SubscriberBackup} from '../../services/journalSubscriberBackupHistory';
import {addMissingSubscriberEntries, previewSubscriberBackup, restoreSubscriberNoteCopy} from '../../services/journalSubscriberBackupPreview';

export default function SubscriberBackupHistory({owner, recoveryOnly = false}: {owner: string; recoveryOnly?: boolean}) {
  const [versions, setVersions] = useState<SubscriberBackup[] | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const unlockedCode = useRef('');
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function forgetCode() {
    clearTimeout(expiry.current);
    unlockedCode.current = '';
  }
  function carryRecoveryCode(value: string) {
    forgetCode();
    unlockedCode.current = value;
    expiry.current = setTimeout(forgetCode, 120000);
  }
  const historyOpened = useRef(false);
  const historyRevision = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef<symbol | null>(null);
  const [selected, setSelected] = useState<SubscriberBackup | null>(null);
  const [code, setCode] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletionNotice, setDeletionNotice] = useState('');
  const [finished, setFinished] = useState(false);
  const [message, setMessage] = useState('');
  const [reviewed, setReviewed] = useState<{
    contents: Awaited<ReturnType<typeof previewSubscriberBackup>>;
    recoveryCode: string;
  } | null>(null);
  function closePreview() {
    setConfirmDelete(false);
    setFinished(false);
    setReviewed(null);
    setSelected(null);
    setCode('');
    setMessage('');
  }
  const load = useCallback(async (before?: string) => {
    historyOpened.current = true;
    const revision = ++historyRevision.current;
    setLoadingHistory(true);
    setError(false);
    try {
      const rows = before ? await listSubscriberBackups(owner, before) : await listSubscriberBackups(owner);
      if (historyRevision.current === revision) {
        setVersions(previous => before ? [...(previous ?? []), ...rows] : rows);
        setHasOlder(rows.length === 10);
      }
    } catch {
      if (historyRevision.current === revision) setError(true);
    } finally {
      if (historyRevision.current === revision) setLoadingHistory(false);
    }
  }, [owner]);

  const loadEnrolledHistory = useCallback(() => {
    if (!historyOpened.current) void load();
  }, [load]);

  useFocusEffect(useCallback(() => {
    let state = AppState.currentState;
    function clearSensitiveState() {
      forgetCode();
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
    function showOwnerHistory(account: string) {
      if (account !== owner) return;
      historyOpened.current = true;
      refreshIfOpen();
    }
    const stored = DeviceEventEmitter.addListener('journalSubscriberBackupStored', showOwnerHistory);
    const recovered = DeviceEventEmitter.addListener('journalSubscriberVaultRecovered', showOwnerHistory);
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

  async function removeVersion() {
    if (!selected || (recoveryOnly && !selected.removalPending) || !confirmDelete || request.current) return;
    const id = Symbol();
    request.current = id;
    setBusy(true);
    try {
      await deleteSubscriberBackup(owner, selected.snapshotId);
      DeviceEventEmitter.emit('journalSubscriberBackupDeleted', owner);
      if (request.current === id) {
        closePreview();
        setDeletionNotice('Cloud backup deleted.');
        await load();
      }
    } catch {
      if (request.current === id) setMessage('Deletion could not be confirmed. Retry to finish removing this version.');
    } finally {
      if (request.current === id) {request.current = null; setBusy(false);}
    }
  }

  async function preview() {
    if (!selected || request.current) return;
    const id = Symbol();
    request.current = id;
    setBusy(true);
    setMessage('');
    const input = code;
    setCode('');
    try {
      const contents = await previewSubscriberBackup(owner, selected, input, () => request.current === id);
      const {records, photos, recordings} = contents;
      if (request.current === id) {
        setReviewed({contents, recoveryCode: input});
        setMessage(`Backup contents · ${records} ${records === 1 ? 'entry' : 'entries'} · ${photos} ${photos === 1 ? 'photo' : 'photos'}` +
          (recordings ? ` · ${recordings} voice ${recordings === 1 ? 'recording' : 'recordings'}` : ''));
      }
    } catch {
      if (request.current === id) setMessage('Couldn’t open this backup. Check your recovery code and connection, then try again.');
    } finally {
      if (request.current === id) {request.current = null; setBusy(false);}
    }
  }

  async function restoreSelection(asCopy: boolean) {
    if (!selected || !reviewed || request.current) return;
    const id = Symbol();
    request.current = id;
    setBusy(true);
    try {
      if (!asCopy) {
        const review = reviewed.contents.recovery;
        if (!review?.ready) return;
        const {added, held, conflicts} = await addMissingSubscriberEntries(owner, selected, reviewed.recoveryCode, review.keys, () => request.current === id);
        if (request.current === id) {
          setReviewed(null);
          setFinished(true);
          const messages = [added ? `Added ${added} missing ${added === 1 ? 'entry' : 'entries'} to this device.` : 'No missing entries were added.'];
          if (held) messages.push(`${held} ${held === 1 ? 'item needs' : 'items need'} verification before restore.`);
          if (conflicts) messages.push(`Kept the existing device version for ${conflicts} ${conflicts === 1 ? 'item' : 'items'}.`);
          setMessage(messages.join(' '));
        }
        return;
      }
      const {added, localConflict} = await restoreSubscriberNoteCopy(owner, selected, reviewed.recoveryCode, () => request.current === id);
      if (request.current === id) {
        setReviewed(null);
        setFinished(true);
        if (localConflict) {
          setMessage('The copy on this phone differs from the backup. Journal kept your local changes.');
        } else {
          setMessage(added ? 'Session Note restored to Moments.' : 'This note is already in Moments.');
        }
      }
    } catch {
      if (request.current === id) {
        setCode(reviewed.recoveryCode);
        setReviewed(null);
        setMessage('Review this backup again. Journal will check the current contents of this phone before restoring.');
      }
    } finally {
      if (request.current === id) {request.current = null; setBusy(false);}
    }
  }

  const latest = versions?.find(row => !row.removalPending);
  return <View>
    {latest && !error && <ThemedText>
      Last confirmed cloud backup · {new Date(latest.createdAt).toLocaleString()}
    </ThemedText>}
    {!error && versions?.length === 0 && <ThemedText>No cloud backups have been saved yet.</ThemedText>}
    <SubscriberFirstPhone owner={owner} recoveryOnly={recoveryOnly} onRecovered={carryRecoveryCode} onEnrolled={loadEnrolledHistory} />
    <ThemedText weight="semiBold">Restore journal entries</ThemedText>
    <ThemedText>Choose a saved backup to preview what you can restore.</ThemedText>
    {versions?.map(row => <Button key={row.snapshotId} disabled={busy}
      title={new Date(row.createdAt).toLocaleString() + ' · ' + Math.ceil(row.bytes / 1024).toLocaleString() + ' KB' + (row.removalPending ? ' · Removal pending' : '')}
      onPress={() => {
        closePreview();
        setDeletionNotice('');
        setSelected(row);
        setCode(unlockedCode.current);
        forgetCode();
      }} />)}
    {hasOlder && versions?.length ? <Button title="Show older backups" disabled={loadingHistory || busy}
      onPress={() => load(versions[versions.length - 1].snapshotId)} /> : null}
    {selected && <View>
      <ThemedText weight="semiBold">Preview backup from {new Date(selected.createdAt).toLocaleString()}</ThemedText>
      {finished || confirmDelete || selected.removalPending ? null : reviewed ? <>
        {reviewed.contents.unavailableAttachments > 0 && <ThemedText>This older backup includes references to missing attachment files. Entries that need those files will be held during restore.</ThemedText>}
        {reviewed.contents.sessionNote && <>
          <ThemedText weight="semiBold">{reviewed.contents.sessionNote.title}</ThemedText>
          <ThemedText>{reviewed.contents.sessionNote.date}</ThemedText>
          <Button title="Restore as a separate note" disabled={busy || reviewed.contents.unavailableAttachments > 0} onPress={() => restoreSelection(true)} />
        </>}
        <>
          {reviewed.contents.entrySections?.map(([label, count]) =>
            <ThemedText key={label}>{label} · {count}</ThemedText>)}
          {reviewed.contents.fileOnlySections?.map(([label, count]) =>
            <ThemedText key={label}>{label} · {count} preserved in archive only</ThemedText>)}
          {reviewed.contents.recovery ? <>
            <ThemedText>{reviewed.contents.recovery.ready} ready to add · {reviewed.contents.recovery.matching} already on this phone</ThemedText>
            {!!reviewed.contents.recovery.recoveredSessionNotes && <ThemedText>Your Session Notes will return to their original dates in Moments.</ThemedText>}
            {reviewed.contents.recovery.conflicts > 0 && <ThemedText>Existing versions kept on this phone · {reviewed.contents.recovery.conflicts}</ThemedText>}
            {reviewed.contents.recovery.held > 0 && <ThemedText>Items held for verification · {reviewed.contents.recovery.held}</ThemedText>}
            {reviewed.contents.recovery.deletions > 0 && <ThemedText>Deletion records skipped · {reviewed.contents.recovery.deletions}</ThemedText>}
            {reviewed.contents.recovery.ready > 0 && <Button title="Add missing items to this device"
              disabled={busy} onPress={() => restoreSelection(false)} />}
          </> : Boolean(reviewed.contents.entrySections?.length) && <ThemedText>Couldn’t compare these items with this phone. Close the preview and try again.</ThemedText>}
        </>
      </> : <>
        <TextInput accessibilityLabel="Backup recovery code" placeholder="Enter your saved recovery code" secureTextEntry
          autoCapitalize="none" autoCorrect={false} editable={!busy} value={code} onChangeText={setCode} />
        <Button title="Preview backup" disabled={busy || !/^[0-9a-f]{64}$/i.test(code.replace(/[\s-]/g, ''))} onPress={preview} />
      </>}
      {(!recoveryOnly || selected.removalPending) && (confirmDelete ? <>
        <ThemedText>Permanently delete this cloud backup from {new Date(selected.createdAt).toLocaleString()}? Your journal entries on this phone stay here.</ThemedText>
        <Button title="Permanently delete this version" disabled={busy} onPress={removeVersion} />
        <Button title="Cancel" disabled={busy} onPress={() => setConfirmDelete(false)} />
      </> : <Button title={selected.removalPending ? 'Finish removal' : 'Delete this cloud version'} disabled={busy}
        onPress={() => {setCode(''); setReviewed(null); setMessage(''); setConfirmDelete(true);}} />)}
      {Boolean(message) && <ThemedText accessibilityLiveRegion="polite">{message}</ThemedText>}
      <Button title={finished ? "Done" : "Close preview"} onPress={closePreview} disabled={busy} />
    </View>}
    {Boolean(deletionNotice) && <ThemedText accessibilityLiveRegion="polite">{deletionNotice}</ThemedText>}
    {error && <ThemedText>Couldn’t load your backups. Check your connection and use a phone enrolled with Journal Cloud.</ThemedText>}
    <Button title={loadingHistory ? 'Loading backups…' : versions ? 'Refresh backups' : 'View recent backups'} onPress={() => load()} disabled={loadingHistory || busy} />
  </View>;
}
