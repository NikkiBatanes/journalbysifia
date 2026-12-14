import AsyncStorage from '@react-native-async-storage/async-storage';
import {getJournalOnboardingSetup} from '../services/journalOnboardingState';
import {localJournalMutations} from './journalMutationCoordinator';

const profileKey = 'journal:local-profile';
const identityFields = ['first_name', 'last_name', 'display_name', 'full_name', 'birth_date'] as const;

export function journalIdentityFields(profile: Record<string, unknown>) {
  const identity: Record<string, string> = {};
  for (const key of identityFields) {
    if (typeof profile[key] === 'string') identity[key] = profile[key];
  }
  return identity;
}

export async function readJournalLocalProfile(): Promise<Record<string, any>> {
  const [raw, setup] = await Promise.all([
    AsyncStorage.getItem(profileKey),
    getJournalOnboardingSetup(),
  ]);
  const fromSetup: Record<string, string> = {};
  if (setup.firstName) fromSetup.first_name = setup.firstName;
  if (setup.lastName) fromSetup.last_name = setup.lastName;
  if (setup.birthDate) fromSetup.birth_date = setup.birthDate;
  let saved;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  const profile = {...fromSetup, ...(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {})};
  return withDisplayName(profile);
}

function withDisplayName(profile: Record<string, any>) {
  if ('first_name' in profile || 'last_name' in profile) {
    const name = [profile.first_name, profile.last_name].filter(Boolean).join(' ');
    return {...profile, full_name: name, display_name: name};
  }
  return profile;
}

export function updateJournalLocalProfile(changes: Record<string, unknown>) {
  return localJournalMutations.runExclusive(async () => {
    const updated = withDisplayName({...await readJournalLocalProfile(), ...changes});
    await AsyncStorage.setItem(profileKey, JSON.stringify(updated));
    return updated;
  });
}
