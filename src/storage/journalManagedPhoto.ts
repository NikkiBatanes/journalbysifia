import {NativeModules, Platform} from 'react-native';
import {toByteArray} from 'base64-js';

const scheme = 'journal-photo://';
const service = 'app.journal.sifia.local-photo-key.v1';
export const isManagedJournalPhoto = (uri?: string) => uri?.startsWith(scheme) === true;

// Concurrent attachments must use the same key. A read-only lookup cannot create one.
let pendingCreation: Promise<string> | undefined;
async function deviceKey(create: boolean) {
  if (pendingCreation) {return pendingCreation;}
  const open = async () => {
    const keychain = require('react-native-keychain') as typeof import('react-native-keychain');
    const credentials = await keychain.getGenericPassword({service, cloudSync: false});
    if (credentials) {
      if (!/^[0-9a-f]{64}$/.test(credentials.password)) {throw new Error('Invalid photo key');}
      return credentials.password;
    }
    if (!create) {throw new Error('Photo key unavailable');}
    // Use the platform generator directly. The JS polyfill permits a debugger-only fallback.
    const bytes = toByteArray(NativeModules.RNGetRandomValues.getRandomBase64(32));
    if (bytes.length !== 32) {throw new Error('Photo key generation failed');}
    const key = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    bytes.fill(0);
    const stored = await keychain.setGenericPassword('journal-media', key, {service,
      cloudSync: false, accessible: keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      securityLevel: keychain.SECURITY_LEVEL.SECURE_SOFTWARE});
    if (!stored) {throw new Error('Could not protect photo key');}
    return key;
  };
  if (!create) {return open();}
  pendingCreation = open().finally(() => {pendingCreation = undefined;});
  return pendingCreation;
}

async function access(uri: string, importing: boolean): Promise<string> {
  let native: typeof import('../native/NativeJournalArchiveCrypto').default;
  try {
    native = require('../native/NativeJournalArchiveCrypto').default;
    if (typeof native?.accessManagedPhoto !== 'function') {throw new Error();}
  } catch {
    throw new JournalPhotoSaveError('This build is missing the photo saver. Install the updated Journal build, then choose the photo again.');
  }
  let key: string;
  try {
    key = await deviceKey(importing);
  } catch (error) {
    if (!importing) {throw error;}
    throw new JournalPhotoSaveError('Journal could not access secure storage on this device. Unlock the device, reopen Journal and try again.');
  }
  try {
    return await native.accessManagedPhoto(uri, key, importing);
  } catch (error) {
    if (!importing || !__DEV__) {throw error;}
    // Inspect the picker copy only after failure. Both native platforms return the same status codes.
    const status = await native.inspectLocalPickerPhoto?.(uri, 16 * 1024 * 1024).catch(() => undefined);
    if (status === -4) {throw new JournalPhotoSaveError('The selected photo exceeds 16 MB. Choose a smaller photo.');}
    if (status === -2) {throw new JournalPhotoSaveError('Journal could not read this selection as a local JPEG or PNG. Try a screenshot saved in Photos.');}
    if (status === -1 || status === -3) {throw new JournalPhotoSaveError('The selected photo could not be read. Open it in your photo library, then choose it again.');}
    throw error;
  }
}

export class JournalPhotoSaveError extends Error {}

export function retainJournalPhoto(uri: string) {
  return access(uri, true);
}

// Previous releases saved the picker's absolute cache URL in the note.
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const photoLeaf = '(' + uuid + '\\.(?:jpg|jpeg|png))';
const iosPicker = new RegExp('^file:///(?:private/)?var/mobile/Containers/Data/Application/' + uuid + '/tmp/' + photoLeaf + '$', 'i');
const androidPicker = new RegExp('^file:///data/(?:user/0|data)/app\\.journal\\.sifia/cache/rn_image_picker_lib_temp_' + photoLeaf + '$', 'i');

function legacyPickerLeaf(uri: string) {
  return (Platform.OS === 'ios' ? iosPicker : androidPicker).exec(uri)?.[1];
}

export function needsJournalPhotoResolution(uri?: string) {
  return !!uri && (isManagedJournalPhoto(uri) || !!legacyPickerLeaf(uri));
}

export async function resolveJournalPhoto(uri: string) {
  if (isManagedJournalPhoto(uri)) return access(uri, false);
  const leaf = legacyPickerLeaf(uri);
  if (!leaf) return uri;
  try {
    return await access(scheme + leaf, false);
  } catch {
    // An older note may still have its picker copy in today's app container.
  }
  const native = require('../native/NativeJournalArchiveCrypto').default as typeof import('../native/NativeJournalArchiveCrypto').default;
  const base = native?.photoPickerBaseUri?.();
  if (!base) return uri;
  const current = base + leaf;
  try {
    const description = await native.describeLocalPickerPhoto(current, 16 * 1024 * 1024);
    if (/^[1-9]\d*:[a-f0-9]{64}$/.test(description)) {
      await retainJournalPhoto(current);
    }
  } catch {
    // A readable picker copy can still be displayed if secure storage is unavailable.
  }
  return current;
}

const voiceLeaf = new RegExp('^' + uuid + '\\.m4a$', 'i');
export function isManagedJournalRecording(uri: string) {
  return uri.startsWith('journal-voice://') && voiceLeaf.test(uri.slice('journal-voice://'.length));
}

export async function resolveJournalRecording(uri: string, forArchive = false): Promise<string> {
  if (isManagedJournalRecording(uri)) return access(scheme + uri.slice('journal-voice://'.length), false);
  if (!forArchive) return uri;
  const parts = uri.split('/');
  const leaf = parts.pop() || '';
  if (!uri.startsWith('file:///') || parts.pop() !== (Platform.OS === 'ios' ? 'VoiceNotes' : 'voice-notes') || !voiceLeaf.test(leaf)) {
    throw new Error('Unsupported Journal recording');
  }
  return NativeModules.SifiaVoiceRecorder.archiveRecording(leaf);
}

export async function restoreJournalPhotos(token: string, sources: string) {
  const native = require('../native/NativeJournalArchiveCrypto').default as typeof import('../native/NativeJournalArchiveCrypto').default;
  if (!await native.restoreManagedPhotos(token, await deviceKey(true), sources)) {
    throw new Error('Reopen the backup to restore its photos.');
  }
}
