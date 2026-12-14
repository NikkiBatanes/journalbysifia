import {DeviceEventEmitter} from 'react-native';
import * as Keychain from 'react-native-keychain';
import {v4 as uuid} from 'uuid';
import {subscriberBackupLimit} from '../../supabase/functions/_shared/journalSubscriberTransferPart';
import {automaticKeyOptions as options, backupSessionId, currentAutomaticState, localUploadContext, withQueue} from './journalSubscriberBackupContext';
import {backupScheduler, scheduleKey, scheduleSubscriberBackup} from './journalSubscriberBackgroundSchedule';
import {subscriberDeviceRequests} from './journalSubscriberDeviceRequests';
import {readJournalCloudBackupAccess} from './journalCloudEntitlementService';
import {prepareSubscriberJournal, withSubscriberJournal} from './journalSavedSessionNoteSnapshot';

const changed = (owner: string) => DeviceEventEmitter.emit('journalSubscriberAutomaticChanged', owner);

export async function subscriberAutomaticStatus(owner: string) {
  const {scope, currentToken} = await localUploadContext(owner);
  const status = await withQueue(async queue => {
    const state = await currentAutomaticState(queue, scope, await currentToken());
    return {enabled: Boolean(state), issue: state?.issue ?? null,
      backgroundAvailable: state ? await scheduleSubscriberBackup(state.consent) : null};
  });
  await currentToken();
  return status;
}

export async function enableSubscriberAutomatic(owner: string, input: string) {
  const ctx = await localUploadContext(owner);
  const code = input.replace(/[-\s]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(code)) throw new Error('Invalid recovery code');
  if (await readJournalCloudBackupAccess(owner) !== 'active') throw new Error('Subscriber access required');
  const session = backupSessionId(await ctx.currentToken());
  const credential = await ctx.archive.wrapSubscriberVaultForDevice(owner.replace(/-/g, ''), ctx.wrapper.vaultId.replace(/-/g, ''), code, ctx.wrapper.wrapped);
  if (!/^[a-f0-9]{64}:01[a-f0-9]{144}$/.test(credential)) throw new Error('Invalid device credential');
  const consent = session + '.' + uuid();
  await withQueue(async queue => {
    const token = await ctx.currentToken();
    if (backupSessionId(token) !== session) throw new Error('Journal sign-in changed');
    const existing = await currentAutomaticState(queue, ctx.scope, token);
    if (existing) { await scheduleSubscriberBackup(existing.consent); return; }
    if (!await Keychain.setGenericPassword(ctx.scope + '/' + ctx.wrapper.fingerprint, credential, {...options(consent),
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY, securityLevel: Keychain.SECURITY_LEVEL.SECURE_SOFTWARE})) {
      throw new Error('Could not save permission on this phone');
    }
    try {
      if (!consent.startsWith(backupSessionId(await ctx.currentToken()) + '.')) throw new Error('Journal sign-in changed');
      await queue.enableAutomatic(ctx.scope, consent);
      await scheduleSubscriberBackup(consent);
    } catch (error) {
      await Keychain.resetGenericPassword(options(consent));
      throw error;
    }
  });
  changed(owner);
}

export async function disableSubscriberAutomatic(owner: string) {
  const {scope, currentToken} = await localUploadContext(owner);
  await withQueue(async queue => {
    await currentToken();
    const setting = await queue.automaticState(scope);
    if (!setting) return;
    await queue.disableAutomatic(scope);
    backupScheduler?.cancel(scheduleKey(setting.consent));
    await Keychain.resetGenericPassword(options(setting.consent));
  });
  changed(owner);
  DeviceEventEmitter.emit('journalSubscriberBackupQueued', owner);
}

// Store a new version locally first. The regular uploader handles all retries.
// A crash after commit retains both the encrypted bytes and the revision marker.
export async function queueAutomaticSubscriberBackup(owner: string, active: () => boolean, backgroundConsent?: string) {
  return subscriberDeviceRequests.runExclusive(async () => {
    const ctx = await localUploadContext(owner);
    const setting = await withQueue(async queue => {
      const state = await currentAutomaticState(queue, ctx.scope, await ctx.currentToken());
      if (state && !backgroundConsent && active()) await scheduleSubscriberBackup(state.consent);
      return state;
    });
    if (backgroundConsent && setting?.consent !== backgroundConsent) return;
    if (!setting || setting.pending || !active()) return;
    let issue: 'size' | 'review' | null = null;
    try {
      if (await readJournalCloudBackupAccess(owner) !== 'active' || !active()) return;
      const credential = await Keychain.getGenericPassword(options(setting.consent));
      if (!credential || credential.username !== ctx.scope + '/' + ctx.wrapper.fingerprint ||
          !/^[a-f0-9]{64}:01[a-f0-9]{144}$/.test(credential.password)) throw new Error('Automatic backup permission unavailable');
      const [secret, wrapped] = credential.password.split(':');
      const journal = await prepareSubscriberJournal(owner);
      if (!active() || !(journal.entrySections.length || journal.fileOnlySections.length)) return;
      let revision = '';
      const fits = await withSubscriberJournal(owner, journal, secret, {...ctx.wrapper, wrapped}, subscriberBackupLimit,
        async ({leaf, snapshotId, containerBytes}) => {
          if (containerBytes > subscriberBackupLimit) return false;
          await withQueue(queue => queue.saveParts(ctx.scope, snapshotId, containerBytes, async offset => {
            if (!active()) throw new Error('Automatic backup paused');
            const part = await ctx.archive.encodeSubscriberVaultPart(leaf, offset, containerBytes);
            if (!setting.consent.startsWith(backupSessionId(await ctx.currentToken()) + '.')) throw new Error('Journal sign-in changed');
            return part;
          }, {consent: setting.consent, revision}));
          DeviceEventEmitter.emit('journalSubscriberBackupQueued', owner);
          return true;
        }, {lastRevision: setting.lastRevision, onRevision: value => { revision = value; }});
      if (!fits) issue = 'size';
      if (!fits || setting.issue) {
        await withQueue(queue => queue.setAutomaticIssue(ctx.scope, setting.consent, issue));
        DeviceEventEmitter.emit('journalSubscriberAutomaticStatus', owner);
      }
      return fits && Boolean(revision);
    } catch (error) {
      if (active()) {
        await withQueue(queue => queue.setAutomaticIssue(ctx.scope, setting.consent, 'review'));
        DeviceEventEmitter.emit('journalSubscriberAutomaticStatus', owner);
      }
      throw error;
    }
  });
}
