import { handleJournalCloudPrepare } from '../_shared/journalCloudPrepareHandler.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
// The app signs for the same project reference as its Supabase configuration.
const projectRef = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/.exec(url)?.[1];
const config = {
  url,
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  audience: Deno.env.get('JOURNAL_CLOUD_PROOF_AUDIENCE') ?? projectRef ?? '',
};
Deno.serve((request: Request) => handleJournalCloudPrepare(request, config, fetch, 'subscriber-replacement'));
