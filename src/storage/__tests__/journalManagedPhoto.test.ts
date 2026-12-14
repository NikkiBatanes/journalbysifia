import {NativeModules, Platform} from 'react-native';
import * as Keychain from 'react-native-keychain';
import archive from '../../native/NativeJournalArchiveCrypto';
import {resolveJournalPhoto, retainJournalPhoto} from '../journalManagedPhoto';

jest.mock('react-native-keychain', () => ({
  getGenericPassword: jest.fn(), setGenericPassword: jest.fn(),
  ACCESSIBLE: {AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'deviceOnly'},
  SECURITY_LEVEL: {SECURE_SOFTWARE: 'secure'},
}));
jest.mock('../../native/NativeJournalArchiveCrypto', () => ({
  __esModule: true, default: {accessManagedPhoto: jest.fn(), photoPickerBaseUri: jest.fn(), describeLocalPickerPhoto: jest.fn(), inspectLocalPickerPhoto: jest.fn()},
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


describe('a Session Note saved with a temporary iPhone photo address', () => {
  const originalOS = Platform.OS;
  const id = 'BEBB15CF-2D17-4C6E-879C-44E578B165C9';
  const leaf = id + '.png';
  const oldUri = 'file:///private/var/mobile/Containers/Data/Application/' + id + '/tmp/' + leaf;
  const base = 'file:///var/mobile/Containers/Data/Application/ADE91FFC-EE68-4E45-B16A-F5C588CB2B71/tmp/';
  beforeEach(() => {
    Platform.OS = 'ios';
    jest.mocked(archive.photoPickerBaseUri).mockReturnValue(base);
    jest.mocked(Keychain.getGenericPassword).mockResolvedValue({
      username: 'journal-media', password: 'ab'.repeat(32), service: 'test', storage: 'keychain',
    });
  });
  afterEach(() => {Platform.OS = originalOS;});

  it('protects the surviving picker file at its current address and reuses the encrypted copy on later opens', async () => {
    jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('128:' + 'a'.repeat(64));
    jest.mocked(archive.accessManagedPhoto).mockRejectedValueOnce(new Error('No protected copy'))
      .mockResolvedValueOnce('journal-photo://' + leaf).mockResolvedValueOnce(base + leaf);
    await expect(resolveJournalPhoto(oldUri)).resolves.toBe(base + leaf);
    expect(archive.accessManagedPhoto).toHaveBeenNthCalledWith(2, base + leaf, 'ab'.repeat(32), true);
    await expect(resolveJournalPhoto(oldUri)).resolves.toBe(base + leaf);
    expect(archive.describeLocalPickerPhoto).toHaveBeenCalledTimes(1);
  });

  it('does not create a key or substitute another attachment when the original bytes are gone', async () => {
    jest.mocked(Keychain.getGenericPassword).mockResolvedValue(false);
    jest.mocked(archive.describeLocalPickerPhoto).mockResolvedValue('-1');
    await expect(resolveJournalPhoto(oldUri)).resolves.toBe(base + leaf);
    expect(Keychain.setGenericPassword).not.toHaveBeenCalled();
    expect(archive.accessManagedPhoto).not.toHaveBeenCalled();
  });
});
