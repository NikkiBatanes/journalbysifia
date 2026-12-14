/**
 * @format
 */

import React from 'react';
import {AppRegistry, Platform} from 'react-native';
import {name as appName} from './app.json';

AppRegistry.registerComponent(appName, () =>
  require('./src/dev/JournalRestoreStartupGate').default,
);

const runBackup = data => require('./src/services/journalSubscriberBackgroundRun').runSubscriberBackgroundBackup(data);
if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask('JournalBackupTask', () => runBackup);
} else if (Platform.OS === 'ios') {
  function BackgroundBackup({run, keyId}) {
    React.useEffect(() => { void runBackup({run, keyId}); }, [run, keyId]);
    return null;
  }
  AppRegistry.registerComponent('JournalBackupTask', () => BackgroundBackup);
}
