import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Button, DeviceEventEmitter, StyleSheet, Switch, TextInput, View} from 'react-native';
import ThemedText from '../common/ThemedText';
import {localBackupAvailable} from '../../services/localBackupReminder';
import type {Note, SubscriberJournal} from '../../services/journalSavedSessionNoteSnapshot';
import {countPendingSubscriberBackups, pendingSubscriberQuotaBlocked, uploadSubscriberBackup, type SubscriberUploadSelection} from '../../services/journalSubscriberBackupUpload';

const retryError = 'Couldn’t confirm pending backups. Tap Retry pending backup when you’re connected.';

export default function SubscriberNoteUpload({owner}: {owner: string}) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [selected, setSelected] = useState<Note | null>(null);
  const [journal, setJournal] = useState<SubscriberJournal | null>(null);
  const [automatic, setAutomatic] = useState<boolean | null>(null);
  const [backgroundAvailable, setBackgroundAvailable] = useState<boolean | null>(null);
  const [automaticSetup, setAutomaticSetup] = useState(false);
  const [automaticIssue, setAutomaticIssue] = useState<'size' | 'review' | null>(null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  const [pending, setPending] = useState<{owner: string; count: number | null; blocked?: boolean} | null>(null);
  const countRevision = useRef(0);
  const refreshCount = useCallback(async () => {
    const revision = ++countRevision.current;
    try {
      const count = await countPendingSubscriberBackups(owner);
      const blocked = count > 0 && await pendingSubscriberQuotaBlocked(owner);
      if (revision !== countRevision.current) return;
      setPending({owner, count, blocked});
      if (count === 0) setMessage(previous => previous === retryError ? '' : previous);
    } catch {
      if (revision === countRevision.current) setPending({owner, count: null});
    }
  }, [owner]);
  useEffect(() => {
    mounted.current = true;
    const refreshOwner = (account: string) => { if (account === owner) void refreshCount(); };
    const queued = DeviceEventEmitter.addListener('journalSubscriberBackupQueued', refreshOwner);
    const stored = DeviceEventEmitter.addListener('journalSubscriberBackupStored', refreshOwner);
    const blocked = DeviceEventEmitter.addListener('journalSubscriberQuotaBlocked', refreshOwner);
    const changed = DeviceEventEmitter.addListener('journalSubscriberBackupQueueChanged', refreshOwner);
    void refreshCount();
    return () => {
      mounted.current = false;
      countRevision.current++;
      queued.remove();
      blocked.remove();
      changed.remove();
      stored.remove();
    };
  }, [owner, refreshCount]);

  useEffect(() => {
    let current = true;
    const {subscriberAutomaticStatus}: typeof import('../../services/journalSubscriberAutomaticBackup') = require('../../services/journalSubscriberAutomaticBackup');
    const refresh = () => subscriberAutomaticStatus(owner).then(value => {
      if (current) {
        setAutomatic(value.enabled);
        setAutomaticIssue(value.issue);
        setBackgroundAvailable(value.backgroundAvailable);
      }
    })
      .catch(() => {if (current) setAutomatic(null);});
    void refresh();
    const changed = DeviceEventEmitter.addListener('journalSubscriberAutomaticChanged', account => {
      if (account === owner) { void refresh(); }
    });
    const attention = DeviceEventEmitter.addListener('journalSubscriberAutomaticStatus', account => {
      if (account === owner) void refresh();
    });
    return () => {current = false; changed.remove(); attention.remove();};
  }, [owner]);

  async function changeAutomatic(enable: boolean) {
    if (running.current || (enable && !journal)) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      const {enableSubscriberAutomatic, disableSubscriberAutomatic}: typeof import('../../services/journalSubscriberAutomaticBackup') =
        require('../../services/journalSubscriberAutomaticBackup');
      if (enable) await enableSubscriberAutomatic(owner, code);
      else await disableSubscriberAutomatic(owner);
      if (mounted.current) {
        setAutomatic(enable);
        setAutomaticSetup(false);
        setAutomaticIssue(null);
        setCode('');
        setJournal(null);
      }
    } catch {
      if (mounted.current) setMessage(enable ? 'Couldn’t enable automatic backup. Check your saved recovery code and connection.' :
        'Couldn’t turn off automatic backup. Please retry.');
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function perform(action: 'journal' | 'automatic' | 'list' | 'upload' | 'retry') {
    if (running.current || (action === 'upload' && !selected && !journal)) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'journal' || action === 'automatic') {
        const {prepareSubscriberJournal}: typeof import('../../services/journalSavedSessionNoteSnapshot') =
          require('../../services/journalSavedSessionNoteSnapshot');
        const snapshot = await prepareSubscriberJournal(owner);
        if (mounted.current) {
          setNotes(null);
          if (action === 'automatic' || snapshot.entrySections.length || snapshot.fileOnlySections.length) {
            setAutomaticSetup(action === 'automatic');
            setJournal(snapshot);
          }
          else setMessage('There is nothing on this phone to back up yet.');
        }
      } else if (action === 'list') {
        const {listSavedSessionNotes}: typeof import('../../services/journalSavedSessionNoteSnapshot') =
          require('../../services/journalSavedSessionNoteSnapshot');
        const available = await listSavedSessionNotes();
        if (mounted.current) setNotes(available);
      } else {
        let selection: SubscriberUploadSelection | undefined;
        if (action === 'upload') {
          if (journal) selection = {journal, code};
          else if (selected) selection = {note: selected, code};
        }
        if (selection) setCode('');
        const status = await uploadSubscriberBackup(owner, selection);
        if (mounted.current) {
          if (selection) {setSelected(null); setJournal(null);}
          if (status === 'too_large') {
            setMessage((journal ? 'This encrypted journal is larger than the 12 MiB cloud backup limit.' : 'This encrypted note is larger than the 12 MiB cloud backup limit.') + (localBackupAvailable
              ? ' To save a file, open Local backup & restore in Account & Data.'
              : ' Choose a smaller note to back up.'));
            return;
          }
          if (selection) setNotes(null);
          const storedMessage = journal ? 'Journal backed up. See Recent cloud backups for this version.' :
            'Session Note backed up. See Recent cloud backups for this version.';
          const messages = {
            empty: '',
            queued: '',
            quota_full: '',
            stored: selection ? storedMessage : 'Pending backups confirmed. See Recent cloud backups.',
          };
          setMessage(messages[status]);
        }
      }
    } catch (error) {
      const messages = {
        journal: error instanceof Error && error.name === 'JournalBackupOwnershipError' ? error.message :
          'Couldn’t prepare the journal on this phone. Reopen Journal and try again.',
        automatic: error instanceof Error && error.name === 'JournalBackupOwnershipError' ? error.message : 'Couldn’t prepare automatic backup on this phone.',
        list: 'Couldn’t read the Session Notes on this phone.',
        upload: error instanceof Error && error.name === 'BackupPhotoExportError' ? error.message :
          'Couldn’t confirm this backup. Check your recovery code and try again.',
        retry: retryError,
      };
      if (mounted.current) setMessage(messages[action]);
    } finally {
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        if (action === 'retry') void refreshCount();
      }
    }
  }

  return <View>
    <ThemedText weight="semiBold">Back up this journal</ThemedText>
    <View style={styles.setting}>
      <View style={styles.settingCopy}>
        <ThemedText weight="semiBold">Automatic backup</ThemedText>
        <ThemedText>{automatic === null ? 'Status unavailable' : automatic ? 'On for this phone' : 'Off for this phone'}</ThemedText>
      </View>
      <Switch accessibilityLabel="Automatic backup" value={automatic === true}
        disabled={busy || automatic === null || Boolean(journal || selected)}
        onValueChange={enable => {if (enable) void perform('automatic'); else void changeAutomatic(false);}} />
    </View>
    {automatic === true && <>
      <ThemedText>Automatic backup is on for this phone. Journal checks after you save an entry or reopen the app.</ThemedText>
      <ThemedText>{backgroundAvailable === false
        ? 'Background scheduling is unavailable. Open Journal while online to back up your changes.'
        : 'Your phone can also back up in the background when it’s unlocked and online.'}</ThemedText>
      {automaticIssue && <ThemedText accessibilityLiveRegion="polite">{automaticIssue === 'size'
        ? 'This journal exceeds the 12 MiB cloud backup limit. You can save an encrypted file in Account & Data.'
        : 'Automatic backup needs attention. Use Back up now to review your journal and see what needs fixing.'}</ThemedText>}
    </>}
    {!selected && !journal && <>
      <ThemedText>Review what this phone will save to your Journal Cloud account. Each encrypted backup can be up to 12 MiB.</ThemedText>
      <Button title="Back up now" disabled={busy} onPress={() => perform('journal')} />
    </>}
    {!selected && !journal && <Button title="Choose a Session Note" disabled={busy} onPress={() => perform('list')} />}
    {!selected && !journal && notes?.length === 0 && <ThemedText>No local Session Notes are available on this phone.</ThemedText>}
    {!selected && !journal && notes?.map(note => <Button key={note.selected_date + '/' + note.id}
      title={(note.title || 'Session Note') + ' · ' + note.selected_date} disabled={busy}
      onPress={() => {setSelected(note); setMessage('');}} />)}
    {(selected || journal) && <>
      {selected && <ThemedText>{(selected.title || 'Session Note') + ' · ' + selected.selected_date}</ThemedText>}
      {journal && <>
        <ThemedText weight="semiBold">{automaticSetup ? 'Back up these records automatically?' : 'Save these records to your signed-in account?'}</ThemedText>
        {journal.entrySections.map(([name, count]) => <ThemedText key={name}>{name} · {count}</ThemedText>)}
        {journal.fileOnlySections.map(([name, count]) => <ThemedText key={name}>{name} · {count} · archive only</ThemedText>)}
        <ThemedText>Includes supported photos and voice recordings in entries, Session Note drafts and guided reflection drafts. Items marked “archive only” stay in the file when you restore entries. Settings may include your name and birthday.</ThemedText>
      </>}
      <TextInput accessibilityLabel="Recovery code for upload" placeholder="Enter your saved recovery code"
        autoCapitalize="none" autoCorrect={false} secureTextEntry editable={!busy} value={code} onChangeText={setCode} />
      {!automaticSetup && <Button title={journal ? "Confirm journal backup" : "Back up selected note"} disabled={busy || !/^[a-f0-9]{64}$/i.test(code.replace(/[\s-]/g, ''))}
        onPress={() => perform('upload')} />}
      {journal && automaticSetup && automatic === false && <>
        <ThemedText>To back up this journal and future changes automatically, allow Journal to unlock your vault on this phone. Allow backups while Journal is open and when your phone schedules them in the background.</ThemedText>
        <Button title="Turn on automatic backup" disabled={busy || !/^[a-f0-9]{64}$/i.test(code.replace(/[\s-]/g, ''))}
          onPress={() => changeAutomatic(true)} />
      </>}
      <Button title={journal ? "Cancel" : "Choose another note"} disabled={busy} onPress={() => {setSelected(null); setJournal(null); setAutomaticSetup(false); setCode('');}} />
    </>}
    {pending?.owner === owner && <ThemedText accessibilityLiveRegion="polite">
      {pending.count === null ? 'Couldn’t check pending backups on this phone.' :
        pending.blocked ? 'Your cloud storage has too little space for a waiting backup. Open Recent cloud backups and delete a version you no longer need. Your pending backup is saved on this phone.' :
        pending.count === 0 ? 'No backups are waiting to upload on this phone.' :
        `${pending.count} ${pending.count === 1 ? 'backup is' : 'backups are'} waiting for cloud confirmation. Journal will retry when you reopen it or reconnect.`}
    </ThemedText>}
    <Button title="Retry pending backup" disabled={busy} onPress={() => perform('retry')} />
    {busy && <ThemedText accessibilityLiveRegion="polite">Working…</ThemedText>}
    {Boolean(message) && <ThemedText accessibilityLiveRegion="polite">{message}</ThemedText>}
  </View>;
}

const styles = StyleSheet.create({
  setting: {flexDirection: 'row', alignItems: 'center', paddingVertical: 12},
  settingCopy: {flex: 1, paddingRight: 12},
});
