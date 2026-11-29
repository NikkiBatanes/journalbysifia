import React, {useCallback, useState} from 'react';
import {AppState, StyleSheet, TouchableOpacity} from 'react-native';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import ThemedText from '../common/ThemedText';
import {readSubscriberRecoveryDeadline} from '../../services/journalCloudEntitlementService';
import {Colors} from '../../theme/colors';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export default function JournalCloudRecoveryReminder({owner}: {owner: string}) {
  const navigation = useNavigation();
  const [notice, setNotice] = useState<{owner: string; deadline: Date} | null>(null);

  useFocusEffect(useCallback(() => {
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function reset() {
      ++revision;
      clearTimeout(timer);
      setNotice(null);
    }
    async function refresh() {
      reset();
      const request = revision;
      try {
        const deadline = await readSubscriberRecoveryDeadline(owner);
        if (request !== revision || !deadline) return;
        const remaining = deadline.getTime() - Date.now();
        if (remaining <= 0) return;
        if (remaining <= WEEK_MS) {
          setNotice({owner, deadline});
          timer = setTimeout(reset, remaining);
        } else {
          // Recheck with the server when the final week begins. Bound long native timers.
          timer = setTimeout(refresh, Math.min(remaining - WEEK_MS, WEEK_MS));
        }
      } catch {
        // An unverified deadline gives us no basis for a reminder.
      }
    }
    if (AppState.currentState == null || AppState.currentState === 'active') void refresh();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
      else reset();
    });
    return () => { subscription.remove(); reset(); };
  }, [owner]));

  if (notice?.owner !== owner) return null;
  const cutoff = notice.deadline.toLocaleString(undefined, {
    month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  return (
    <TouchableOpacity accessibilityRole="button" onPress={() => navigation.navigate('JournalCloud')} style={styles.card}>
      <ThemedText weight="semiBold" style={styles.title}>Your cloud recovery period is ending</ThemedText>
      <ThemedText style={styles.detail}>Restore your cloud backups before {cutoff}.</ThemedText>
      <ThemedText weight="semiBold" style={styles.link}>View backups</ThemedText>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {backgroundColor: Colors.cardBackground, borderColor: Colors.cardBorder, borderWidth: 1, borderRadius: 18, padding: 16, marginBottom: 12},
  title: {color: Colors.text, fontSize: 17},
  detail: {color: Colors.text, marginTop: 4},
  link: {color: Colors.sage, marginTop: 8},
});
