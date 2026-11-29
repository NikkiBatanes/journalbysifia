import React, {useEffect, useRef, useState} from 'react';
import {AppState, Button, TextInput, View} from 'react-native';
import SubscriberNoteUpload from './SubscriberNoteUpload';
import ThemedText from '../common/ThemedText';
import {hasConfirmedSubscriberEnrollment, confirmSubscriberEnrollment, startSubscriberEnrollment} from '../../services/journalSubscriberEnrollment';

type Setup = Awaited<ReturnType<typeof startSubscriberEnrollment>>;

export default function SubscriberFirstPhone({owner}: {owner: string}) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [input, setInput] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [visible, setVisible] = useState(AppState.currentState === 'active');
  const running = useRef(false);
  const revision = useRef(0);

  useEffect(() => {
    const current = revision.current;
    hasConfirmedSubscriberEnrollment(owner).then(confirmed => {
      if (confirmed && revision.current === current) setRegistered(true);
    }).catch(() => {});
    const sub = AppState.addEventListener('change', state => {
      setVisible(state === 'active');
      if (state !== 'active') setInput('');
    });
    return () => {revision.current++; sub.remove();};
  }, [owner]);

  async function act() {
    if (running.current) return;
    const current = revision.current;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (setup) {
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
      if (current === revision.current) setMessage(setup
        ? 'Couldn’t register this phone. Check your saved code and connection, then try again.'
        : 'Couldn’t start first-phone setup. Check your connection. If you already have a vault, use your enrolled phone.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (!visible) return null;
  if (registered) return <View><ThemedText>This phone completed Journal Cloud setup.</ThemedText><SubscriberNoteUpload owner={owner} /></View>;
  return <View>
    <ThemedText weight="semiBold">Set up your first phone</ThemedText>
    {setup && <>
      {Boolean(setup.code) && <>
        <ThemedText>Save this recovery code somewhere private that you can reach if you lose this phone.</ThemedText>
        <ThemedText selectable>{setup.code.match(/.{4}/g)?.join('-')}</ThemedText>
      </>}
      <TextInput accessibilityLabel="Saved recovery code" placeholder="Enter your saved recovery code"
        autoCapitalize="none" autoCorrect={false} secureTextEntry value={input} onChangeText={setInput} />
    </>}
    {Boolean(message) && <ThemedText accessibilityLiveRegion="polite">{message}</ThemedText>}
    <Button title={busy ? 'Checking…' : setup ? 'Confirm recovery code' : 'Set up first phone'}
      disabled={busy || Boolean(setup && input.replace(/[\s-]/g, '').length !== 64)} onPress={act} />
  </View>;
}
