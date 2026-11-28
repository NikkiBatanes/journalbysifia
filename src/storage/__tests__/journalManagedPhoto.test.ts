import {NativeModules} from 'react-native';
import * as Keychain from 'react-native-keychain';
import archive from '../../native/NativeJournalArchiveCrypto';
import {resolveJournalPhoto, retainJournalPhoto} from '../journalManagedPhoto';

jest.mock('react-native-keychain', () => ({
  getGenericPassword: jest.fn(), setGenericPassword: jest.fn(),
  ACCESSIBLE: {AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'deviceOnly'},
  SECURITY_LEVEL: {SECURE_SOFTWARE: 'secure'},
}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({
  __esModule: true, default: {accessManagedPhoto: jest.fn(), inspectLocalPickerPhoto: jest.fn()},
}));

beforeEach(() => jest.resetAllMocks());

it('keeps legacy references readable without opening a keychain', async () => {
  expect(await resolveJournalPhoto('file:///legacy.jpg')).toBe('file:///legacy.jpg');
  expect(Keychain.getGenericPassword).not.toHaveBeenCalled();
});

it('identifies an older installed build before accessing the device key', async () => {
  const save = archive.accessManagedPhoto;
  try {
    Object.assign(archive, {accessManagedPhoto: undefined});
    await expect(retainJournalPhoto('file:///picker.png')).rejects.toThrow('missing the photo saver');
    expect(Keychain.getGenericPassword).not.toHaveBeenCalled();
  } finally {
    archive.accessManagedPhoto = save;
  }
});

it('distinguishes a keychain error from a photo selection error', async () => {
  jest.mocked(Keychain.getGenericPassword).mockRejectedValue(new Error());
  await expect(retainJournalPhoto('file:///picker.png')).rejects.toThrow('secure storage');
  expect(archive.inspectLocalPickerPhoto).not.toHaveBeenCalled();
});

it.each([
  [-1, 'could not be read'], [-2, 'local JPEG or PNG'], [-3, 'could not be read'],
  [-4, 'exceeds 16 MB'], [128, 'native save failed'],
] as const)('reports the reason for a failed save when the picker inspection returns %i', async (status, message) => {
  jest.mocked(Keychain.getGenericPassword).mockResolvedValue({
    username: 'journal-media', password: 'ab'.repeat(32), service: 'test', storage: 'keychain',
  });
  jest.mocked(archive.accessManagedPhoto).mockRejectedValue(new Error('native save failed'));
  jest.mocked(archive.inspectLocalPickerPhoto).mockResolvedValue(status);
  await expect(retainJournalPhoto('file:///picker.png')).rejects.toThrow(message);
});

it('never replaces a missing key while trying to display a protected photo', async () => {
  jest.mocked(Keychain.getGenericPassword).mockResolvedValue(false);
  await expect(resolveJournalPhoto('journal-photo://example')).rejects.toThrow('Photo key unavailable');
  expect(Keychain.setGenericPassword).not.toHaveBeenCalled();
  expect(archive.accessManagedPhoto).not.toHaveBeenCalled();
});

it('uses one device-only key when two attachments arrive together', async () => {
  NativeModules.RNGetRandomValues = {getRandomBase64: jest.fn(() => Buffer.alloc(32, 171).toString('base64'))};
  jest.mocked(Keychain.getGenericPassword).mockResolvedValue(false);
  jest.mocked(Keychain.setGenericPassword).mockResolvedValue({service: 'local', storage: 'keychain'});
  jest.mocked(archive.accessManagedPhoto).mockImplementation(async uri => uri.replace('file:///', 'journal-photo://'));
  expect(await Promise.all([retainJournalPhoto('file:///a'), retainJournalPhoto('file:///b')]))
    .toEqual(['journal-photo://a', 'journal-photo://b']);
  expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
  expect(Keychain.setGenericPassword).toHaveBeenCalledWith('journal-media', 'ab'.repeat(32),
    expect.objectContaining({cloudSync: false, accessible: 'deviceOnly'}));
});

it('can save a replacement while a missing photo is checking for its device key', async () => {
  NativeModules.RNGetRandomValues = {getRandomBase64: jest.fn(() => Buffer.alloc(32, 171).toString('base64'))};
  jest.mocked(Keychain.getGenericPassword).mockResolvedValue(false);
  jest.mocked(Keychain.setGenericPassword).mockResolvedValue({service: 'local', storage: 'keychain'});
  jest.mocked(archive.accessManagedPhoto).mockResolvedValue('journal-photo://replacement');

  const missing = resolveJournalPhoto('journal-photo://missing');
  const replacement = retainJournalPhoto('file:///replacement');
  await expect(missing).rejects.toThrow('Photo key unavailable');
  await expect(replacement).resolves.toBe('journal-photo://replacement');
  expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
  expect(archive.accessManagedPhoto).toHaveBeenCalledTimes(1);
});
