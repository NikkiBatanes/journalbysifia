import {ENV} from '../config/environment';
import {journalUuid as uuid} from './journalRecoveryWrapper';
import {supabase} from './supabaseClient';
import {TIMEOUT_CONFIGS, withAbortableTimeout} from '../utils/apiTimeout';

export function subscriberConnection(owner: string, route: 'journal-cloud-subscriber-history' | 'journal-cloud-subscriber-device' | 'journal-cloud-subscriber-replacement' | 'journal-cloud-subscriber-upload') {
  const origin = ENV.SUPABASE_URL.replace(/\/$/, '');
  const localSimulator = __DEV__ && ENV.isDevelopment && origin === 'http://127.0.0.1:55321';
  const audience = localSimulator ? 'journal-recovery-local' : /^https:\/\/([a-z0-9-]{1,100})\.supabase\.co$/.exec(origin)?.[1];
  if (!audience || !uuid.test(owner)) throw new Error('Invalid Journal account or project');

  async function currentToken() {
    const {data: {session}, error} = await supabase.auth.getSession();
    if (error || session?.user.id !== owner || !session.access_token) throw new Error('Journal account changed');
    return session.access_token;
  }
  async function request(body: object, parent?: AbortSignal) {
    const token = await currentToken();
    const {data, error} = await withAbortableTimeout(signal => supabase.functions.invoke(route, {
      body, headers: {Authorization: 'Bearer ' + token}, signal,
    }), TIMEOUT_CONFIGS.API_CALL, parent);
    if (error) throw error;
    return data;
  }

  return {audience, endpoint: origin + '/functions/v1/' + route, currentToken, request};
}
