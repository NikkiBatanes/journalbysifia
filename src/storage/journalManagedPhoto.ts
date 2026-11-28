import {NativeModules} from 'react-native';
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

export function resolveJournalPhoto(uri: string) {
  return isManagedJournalPhoto(uri) ? access(uri, false) : Promise.resolve(uri);
}

export async function restoreJournalPhotos(token: string, sources: string) {
  const native = require('../native/NativeJournalArchiveCrypto').default as typeof import('../native/NativeJournalArchiveCrypto').default;
  if (!await native.restoreManagedPhotos(token, await deviceKey(true), sources)) {
    throw new Error('Reopen the backup to restore its photos.');
  }
}
