import {createJournalMutationCoordinator} from '../storage/journalMutationCoordinator';

// Upload, history and download share the enrolled device's single-use challenge.
export const subscriberDeviceRequests = createJournalMutationCoordinator();
