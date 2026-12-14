import {projectLocalDailyJournalForSharing} from '../compatibility/sharedDailyJournalFieldContract';
import {projectLocalPrayerForSharing} from '../compatibility/sharedPrayerFieldContract';
import {projectLocalReflectionForSharing} from '../compatibility/sharedReflectionFieldContract';
import {projectLocalTimeBlockForSharing} from '../compatibility/sharedTimeBlockFieldContract';
import {journalUuid} from './journalRecoveryWrapper';
import {journalBackupIdentityCounts, sortedRecordJson, type EntryOwnership} from './compareJournalBackupEntries';
import type {JournalBackupInventory} from './journalBackupInventory';
import {TIMEOUT_CONFIGS, withAbortableTimeout} from '../utils/apiTimeout';

type Table = 'journal_entries' | 'prayers' | 'reflection_entries' | 'time_blocks';
type Entry = JournalBackupInventory['journalRecords' | 'reflectionRecords' | 'prayerRecords'][number];
type Candidate = {entry: Entry; table: Table; serverId: string; base: object};
type AccountRow = Record<string, unknown>;

// Preserve Postgres sub-millisecond precision when comparing UTC instants.
function revision(value: unknown) {
  if (typeof value !== 'string') return;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return;
  const second = Date.parse(match[1] + match[3]);
  if (Number.isFinite(second)) return String(second) + '/' + (match[2] ?? '').padEnd(6, '0');
}

function currentVersion(candidate: Candidate, row: AccountRow, owner: string) {
  const {entry, base, table, serverId} = candidate;
  const updated = revision(entry.updated_at);
  if (row.id !== serverId || row.user_id !== owner || !updated || revision(row.updated_at) !== updated ||
      row.deleted_at != null || (row.deleted != null && row.deleted !== false) ||
      (row.is_deleted != null && row.is_deleted !== false)) return false;

  // Compare in both directions. An unmapped populated server field can carry
  // newer writing, a bundled child, or recurrence information.
  const observed = {...row};
  for (const field of ['id', 'user_id', 'created_at', 'updated_at', 'is_deleted', 'deleted', 'deleted_at']) delete observed[field];
  for (const field of Object.keys(observed)) {
    if (observed[field] === null && !Object.prototype.hasOwnProperty.call(base, field)) delete observed[field];
  }
  if (table === 'journal_entries') {
    const archived = base as {content: string};
    const content = typeof observed.content === 'string' ? observed.content : JSON.stringify(observed.content);
    if (!content) return false;
    try {
      if (sortedRecordJson(JSON.parse(content)) !== sortedRecordJson(JSON.parse(archived.content))) return false;
    } catch {return false;}
    observed.content = archived.content;
  }
  if (!('metadata' in base) && sortedRecordJson(observed.metadata) === '{}') delete observed.metadata;
  if (table === 'reflection_entries' && !('tags' in base) && Array.isArray(observed.tags) && !observed.tags.length) delete observed.tags;
  if (table === 'time_blocks') {
    if (observed.repeat_frequency === 'never') delete observed.repeat_frequency;
    if (sortedRecordJson(observed.repeat_rule) === '{"frequency":"never"}') delete observed.repeat_rule;
    const archivedVersion = JSON.parse(entry.content).version;
    if (Number.isSafeInteger(archivedVersion) && observed.version === archivedVersion) delete observed.version;
  }
  return sortedRecordJson(observed) === sortedRecordJson(base);
}

export async function reviewLinkedBackupEntries(owner: string, checkOwner: () => Promise<unknown>,
  backup: JournalBackupInventory, device: JournalBackupInventory, missing: ReadonlySet<string>) {
  if (!journalUuid.test(owner)) throw new Error('Invalid restore account');
  await checkOwner();
  const destinationIds = journalBackupIdentityCounts(device);
  const archivedIds = journalBackupIdentityCounts(backup);
  const blocked = new Set<string>();
  const eligible = new Set<string>();
  const candidates: Candidate[] = [];

  function consider(entry: Entry & EntryOwnership, table: Table, project: () =>
    {status: string; base?: object; hasDeviceOnlyFields?: boolean}) {
    if (!missing.has(entry.id)) return;
    const ids = [entry.id, entry.server_id].filter((id): id is string => typeof id === 'string');
    if (ids.some(id => destinationIds.has(id.toLowerCase()) || archivedIds.get(id.toLowerCase()) !== 1)) {
      blocked.add(entry.id);
      return;
    }
    if (entry.linked_account_id !== owner || (entry.user_id != null && entry.user_id !== owner) || entry.deleted) return;
    const projection = project();
    if (projection.status === 'journal_only' && entry.server_id == null && entry.sync_status === 'local') {
      eligible.add(entry.id);
      return;
    }
    // Some synced rows use their original UUID as the remote ID.
    const serverId = entry.server_id ?? entry.id;
    if (projection.status === 'supported' && projection.base && !projection.hasDeviceOnlyFields &&
        entry.sync_status === 'synced' && typeof serverId === 'string' && journalUuid.test(serverId)) {
      candidates.push({table, entry, base: projection.base, serverId});
    }
  }

  for (const row of backup.journalRecords) {
    if (row.content_type === 'time_block') consider(row, 'time_blocks', () => projectLocalTimeBlockForSharing(row));
    else consider(row, 'journal_entries', () => projectLocalDailyJournalForSharing(row));
  }
  for (const row of backup.reflectionRecords) consider(row, 'reflection_entries', () => projectLocalReflectionForSharing(row));
  for (const row of backup.prayerRecords) consider(row, 'prayers', () => projectLocalPrayerForSharing(row));

  async function verified(subset: Candidate[]) {
    const matches = new Set<string>();
    if (!subset.length) return matches;
    const {supabase}: typeof import('./supabaseClient') = require('./supabaseClient');
    for (const table of new Set(subset.map(candidate => candidate.table))) {
      const family = subset.filter(candidate => candidate.table === table);
      for (let i = 0; i < family.length; i += 50) {
        const batch = family.slice(i, i + 50);
        await checkOwner();
        const {data, error} = await withAbortableTimeout(async signal => await supabase.from(table).select('*')
          .eq('user_id', owner).in('id', batch.map(candidate => candidate.serverId)).abortSignal(signal), TIMEOUT_CONFIGS.API_CALL);
        if (error || !Array.isArray(data)) throw new Error('Could not verify the current account records');
        const rows = new Map(data.map(row => [row.id, row]));
        if (rows.size !== data.length) throw new Error('Ambiguous account record');
        for (const candidate of batch) {
          const row = rows.get(candidate.serverId);
          if (row && currentVersion(candidate, row, owner)) matches.add(candidate.entry.id);
        }
      }
    }
    await checkOwner();
    return matches;
  }
  for (const id of await verified(candidates)) eligible.add(id);
  return {eligible, blocked, async recheck(added: ReadonlySet<string>) {
    await checkOwner();
    const selected = candidates.filter(candidate => added.has(candidate.entry.id));
    if ((await verified(selected)).size !== selected.length) throw new Error('Account records changed during restore');
  }};
}
