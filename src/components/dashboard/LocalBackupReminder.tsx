import React, {useCallback, useState} from 'react';
import {AppState, StyleSheet, TouchableOpacity} from 'react-native';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import type {BottomTabNavigationProp} from '@react-navigation/bottom-tabs';
import type {BottomTabParamList} from '../../navigation/types';
import {localBackupReminderDueAt} from '../../services/localBackupReminder';
import {Colors} from '../../theme/colors';
import ThemedText from '../common/ThemedText';

export default function LocalBackupReminder() {
  const navigation = useNavigation<BottomTabNavigationProp<BottomTabParamList>>();
  const [due, setDue] = useState(false);
  useFocusEffect(useCallback(() => {
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function clear() {
      ++request;
      clearTimeout(timer);
      setDue(false);
    }
    async function refresh() {
      clear();
      const current = request;
      try {
        const dueAt = await localBackupReminderDueAt();
        if (current !== request || dueAt === null) return;
        const remaining = dueAt - Date.now();
        if (remaining <= 0) setDue(true);
        else timer = setTimeout(refresh, Math.min(remaining, 86400000));
      } catch {
        // A reminder requires a readable preference on this device.
      }
    }
    if (AppState.currentState == null || AppState.currentState === 'active') refresh();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
      else clear();
    });
    return () => { listener.remove(); clear(); };
  }, []));

  if (!due) return null;
  return (
    <TouchableOpacity accessibilityRole="button" style={styles.card}
      onPress={() => navigation.navigate('More', {openLocalBackup: true})}>
      <ThemedText weight="semiBold" style={styles.title}>Time for a local backup</ThemedText>
      <ThemedText style={styles.detail}>Save a fresh copy of your journal to Files.</ThemedText>
      <ThemedText weight="semiBold" style={styles.action}>Open local backup</ThemedText>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {backgroundColor: Colors.cardBackground, borderColor: Colors.cardBorder, borderWidth: 1, borderRadius: 18, padding: 16, marginBottom: 12},
  title: {color: Colors.text, fontSize: 17},
  detail: {color: Colors.text, marginTop: 4},
  action: {color: Colors.sage, marginTop: 8},
});
