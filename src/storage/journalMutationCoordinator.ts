import type {JournalBackupRestoreMutationCoordinator} from '../services/journalBackupRestoreExecutor';

// One queue per storage destination, shared by its readers and writers.
// Call only at the outer boundary of an operation. Nested acquisition would wait on itself.
export function createJournalMutationCoordinator(): JournalBackupRestoreMutationCoordinator {
  let tail = Promise.resolve();
  return {
    runExclusive<T>(work: () => Promise<T>): Promise<T> {
      const result = tail.then(work);
      tail = result.then(() => {}, () => {});
      return result;
    },
  };
}

export const localJournalMutations = createJournalMutationCoordinator();

const writeListeners = new Set<() => void>();

export function onLocalJournalWrite(listener: () => void) {
  writeListeners.add(listener);
  return () => {writeListeners.delete(listener);};
}

/** Wrap a storage operation for callers outside the local journal queue. */
export function coordinatedJournalWrite<Args extends unknown[], Result>(
  write: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    const result = await localJournalMutations.runExclusive(() => write(...args));
    writeListeners.forEach(listener => listener());
    return result;
  };
}
