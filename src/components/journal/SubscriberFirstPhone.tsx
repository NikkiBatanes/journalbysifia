import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppState, Button, DeviceEventEmitter, TextInput, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import SubscriberNoteUpload from './SubscriberNoteUpload';
import ThemedText from '../common/ThemedText';
import {hasConfirmedSubscriberEnrollment, confirmSubscriberEnrollment, recoverSubscriberEnrollment, startSubscriberEnrollment} from '../../services/journalSubscriberEnrollment';

type Setup = Awaited<ReturnType<typeof startSubscriberEnrollment>>;

export default function SubscriberFirstPhone({owner, recoveryOnly = false, onRecovered, onEnrolled}: {owner: string; recoveryOnly?: boolean; onRecovered?: (code: string) => void; onEnrolled?: () => void}) {
  const [recovering, setRecovering] = useState(recoveryOnly);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [input, setInput] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [visible, setVisible] = useState(AppState.currentState === 'active');
  const running = useRef(false);
  const revision = useRef(0);

  const recoveryVisit = useRef(0);
  useFocusEffect(useCallback(() => () => {
    recoveryVisit.current++;
    setInput('');
  }, []));

  useEffect(() => {
    const current = revision.current;
    hasConfirmedSubscriberEnrollment(owner).then(confirmed => {
      if (confirmed && revision.current === current) setRegistered(true);
    }).catch(() => {});
    const sub = AppState.addEventListener('change', state => {
      setVisible(state === 'active');
      if (state !== 'active') { recoveryVisit.current++; setInput(''); }
    });
    return () => {revision.current++; sub.remove();};
  }, [owner]);

  useEffect(() => {
    if (registered && visible) onEnrolled?.();
  }, [registered, visible, onEnrolled]);

  async function act() {
    if (running.current) return;
    const current = revision.current;
    const visit = recoveryVisit.current;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (recovering) {
        await recoverSubscriberEnrollment(owner, input);
        if (current === revision.current) {
          setInput('');
          setRegistered(true);
          if (visit === recoveryVisit.current && AppState.currentState === 'active') onRecovered?.(input);
          DeviceEventEmitter.emit('journalSubscriberVaultRecovered', owner);
        }
      } else if (setup) {
        await confirmSubscriberEnrollment(owner, setup.record, input);
        if (current === revision.current) {setRegistered(true); setSetup(null); setInput('');}
      } else {
        const result = await startSubscriberEnrollment(owner);
        if (current === revision.current) {
          if (result.record.confirmed) setRegistered(true);
          else setSetup(result);
        }
      }
    } catch {
      if (current === revision.current) {
        if (recovering) setMessage('Couldn’t recover this vault. Check your Journal account, recovery code and connection, then try again.');
        else if (setup) setMessage('Couldn’t register this phone. Check your saved code and connection, then try again.');
        else setMessage('Couldn’t start first-phone setup. If you already have a vault, choose “Recover an existing vault.”');
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (!visible) return null;
  if (registered) return <View>
    <ThemedText>{recovering ? 'This phone can now open your cloud backups.' : 'This phone completed Journal Cloud setup.'}</ThemedText>
    {!recoveryOnly && <SubscriberNoteUpload key={owner} owner={owner} />}
  </View>;
  return <View>
    <ThemedText weight="semiBold">{recovering ? 'Recover your Journal Vault' : 'Set up your first phone'}</ThemedText>
    {!recovering && <ThemedText>Set up this phone and save your recovery code. Then you can turn on automatic backup.</ThemedText>}
    {recovering && <ThemedText>Enter the recovery code you saved when you first set up Journal Cloud.</ThemedText>}
    {(setup || recovering) && <>
      {setup?.code ? <>
        <ThemedText>Save this recovery code somewhere private that you can reach if you lose this phone.</ThemedText>
        <ThemedText selectable>{setup.code.match(/.{4}/g)?.join('-')}</ThemedText>
      </> : null}
      <TextInput accessibilityLabel="Saved recovery code" placeholder="Enter your saved recovery code"
        autoCapitalize="none" autoCorrect={false} secureTextEntry value={input} onChangeText={setInput} />
    </>}
    {Boolean(message) && <ThemedText accessibilityLiveRegion="polite">{message}</ThemedText>}
    <Button title={busy ? 'Checking…' : recovering ? 'Recover vault on this phone' : setup ? 'Confirm recovery code' : 'Set up first phone'}
      disabled={busy || Boolean((setup || recovering) && !/^[0-9a-f]{64}$/i.test(input.replace(/[\s-]/g, '')))} onPress={act} />
    {!recoveryOnly && !setup && <Button title={recovering ? 'Back to first-phone setup' : 'Recover an existing vault'}
      disabled={busy} onPress={() => {setRecovering(!recovering); setInput(''); setMessage('');}} />}
  </View>;
}
