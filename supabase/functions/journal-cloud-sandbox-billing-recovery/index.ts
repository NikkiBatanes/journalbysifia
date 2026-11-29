import {recoverSandboxBilling} from '../_shared/journalCloudSandboxBillingRecovery.ts';

Deno.serve(request => recoverSandboxBilling(request, {
  url: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  projectId: Deno.env.get('REVENUECAT_PROJECT_ID') ?? '',
  revenueCatKey: Deno.env.get('REVENUECAT_V2_SECRET_API_KEY') ?? '',
}));
