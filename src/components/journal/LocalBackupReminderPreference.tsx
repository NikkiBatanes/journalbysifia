import React, {useCallback, useRef, useState} from 'react';
import {StyleSheet, Switch, Text, View} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {weeklyReminderKey} from '../../services/localBackupReminder';
import {useTheme} from '../../theme/ThemeContext';

export default function LocalBackupReminderPreference() {
  const {colors, fontFamily} = useTheme();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const writing = useRef(false);
  const revision = useRef(0);
  useFocusEffect(useCallback(() => {
    const request = ++revision.current;
    AsyncStorage.getItem(weeklyReminderKey).then(value => {
      if (request === revision.current && !writing.current) {
        setEnabled(Number.isFinite(Date.parse(value ?? '')));
        setError('');
      }
    }).catch(() => {
      if (request === revision.current && !writing.current) setError('Couldn’t read your reminder setting. Reopen More to try again.');
    });
    return () => { ++revision.current; };
  }, []));

  async function change(next: boolean) {
    if (writing.current) return;
    ++revision.current;
    writing.current = true;
    setSaving(true);
    setError('');
    try {
      if (next) await AsyncStorage.setItem(weeklyReminderKey, new Date().toISOString());
      else await AsyncStorage.removeItem(weeklyReminderKey);
      setEnabled(next);
    } catch {
      setError('Couldn’t save your reminder setting. Try again.');
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Text style={[styles.label, {color: colors.text, fontFamily}]}>Weekly backup reminder on Today</Text>
        <Switch accessibilityLabel="Weekly backup reminder on Today" value={enabled === true}
          disabled={enabled === null || saving} onValueChange={change} />
      </View>
      {error ? <Text accessibilityLiveRegion="polite" style={{color: colors.text, fontFamily}}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {paddingHorizontal: 16, paddingBottom: 16},
  row: {minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12},
  label: {flex: 1},
});
