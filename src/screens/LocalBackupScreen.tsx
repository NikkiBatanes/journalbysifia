import React from 'react';
import {Platform, ScrollView, StyleSheet, View} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import HeaderCloseButton from '../components/common/HeaderCloseButton';
import LocalBackupReminderPreference from '../components/journal/LocalBackupReminderPreference';
import SampleLocalBackup from '../dev/SampleLocalBackup';
import {useTheme} from '../theme/ThemeContext';

export default function LocalBackupScreen() {
  const navigation = useNavigation();
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <SafeAreaView edges={['left', 'right']} style={[styles.sheet, {backgroundColor: colors.lightBackground}]}>
      {Platform.OS !== 'ios' && <View style={styles.bar}>
        <HeaderCloseButton accessibilityLabel="Close local backup" onPress={() => navigation.goBack()} />
      </View>}
      <ScrollView style={styles.scroll} automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled"
        contentContainerStyle={{paddingBottom: Math.max(insets.bottom, 20) + 12}}>
        <View style={styles.content}>
          <SampleLocalBackup><LocalBackupReminderPreference /></SampleLocalBackup>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  sheet: {flex: 1},
  scroll: {flex: 1},
  bar: {alignItems: 'flex-end', paddingTop: 14, paddingHorizontal: 18},
  content: {width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 8},
});
