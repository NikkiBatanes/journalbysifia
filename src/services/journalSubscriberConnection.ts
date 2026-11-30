import {ENV} from '../config/environment';
import {journalUuid as uuid} from './journalRecoveryWrapper';
import {supabase} from './supabaseClient';

export function subscriberConnection(owner: string, route: 'journal-cloud-subscriber-history' | 'journal-cloud-subscriber-device' | 'journal-cloud-subscriber-replacement' | 'journal-cloud-subscriber-upload') {
  const audience = /^https:\/\/([a-z0-9-]{1,100})\.supabase\.co\/?$/.exec(ENV.SUPABASE_URL)?.[1];
  if (!audience || !uuid.test(owner)) throw new Error('Invalid Journal account or project');

  async function currentToken() {
    const {data: {session}, error} = await supabase.auth.getSession();
    if (error || session?.user.id !== owner || !session.access_token) throw new Error('Journal account changed');
    return session.access_token;
  }
  async function request(body: object) {
    const token = await currentToken();
    const {data, error} = await supabase.functions.invoke(route, {
      body, headers: {Authorization: 'Bearer ' + token},
    });
    if (error) throw error;
    return data;
  }

  return {audience, currentToken, request};
}
