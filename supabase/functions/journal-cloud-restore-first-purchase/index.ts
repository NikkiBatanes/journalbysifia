import {restoreFirstPurchase} from '../_shared/journalCloudFirstPurchaseRestore.ts';
import {schedulerServiceKey} from '../_shared/schedulerServiceKey.ts';

Deno.serve(request => restoreFirstPurchase(request, {
  url: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: schedulerServiceKey(),
  projectId: Deno.env.get('REVENUECAT_PROJECT_ID') ?? '',
  revenueCatKey: Deno.env.get('REVENUECAT_V2_SECRET_API_KEY') ?? '',
}));
