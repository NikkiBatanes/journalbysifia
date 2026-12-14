import nodemailer from 'npm:nodemailer@10.6.5';
import {schedulerServiceKey} from '../_shared/schedulerServiceKey.ts';

const sender = 'journal@sifia.app';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Claim = {attempt_id: string; email: string; deadline: string; notice_kind: 'service_ended' | 'final_week'};

function validMailbox(address: unknown): address is string {
  return typeof address === 'string' && address.length <= 254 &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(address);
}

// A lost acknowledgement after DATA can mean the mail server accepted the message.
function failureOutcome(failure: unknown): 'retry' | 'uncertain' {
  const error = failure as {responseCode?: number; code?: string};
  if (error?.responseCode && error.responseCode >= 400 && error.responseCode < 600) return 'retry';
  return error?.code === 'EAUTH' || error?.code === 'EDNS' ? 'retry' : 'uncertain';
}

Deno.serve(async request => {
  const dispatch = request.headers.get('X-Journal-Dispatch-Id') ?? '';
  if (request.method !== 'POST' || !uuid.test(dispatch)) return new Response(null, {status: 403});
  const subscriberEnabled = Deno.env.get('JOURNAL_RECOVERY_REMINDERS_ENABLED') === 'true';
  const qaInbox = Deno.env.get('JOURNAL_REMINDER_QA_INBOX');
  if (!subscriberEnabled && !validMailbox(qaInbox)) return new Response(null, {status: 503});
  const key = schedulerServiceKey();
  const url = Deno.env.get('SUPABASE_URL');
  const user = Deno.env.get('JOURNAL_REMINDER_SMTP_USER') || sender;
  const pass = Deno.env.get('JOURNAL_REMINDER_SMTP_PASSWORD');
  if (!key || !url || !pass) return new Response(null, {status: 503});
  const headers: Record<string,string> = {apikey: key, 'Content-Type': 'application/json'};
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  async function rpc(name: string, params: object) {
    const response = await fetch(new URL('/rest/v1/rpc/' + name, url), {
      method: 'POST', headers, body: JSON.stringify(params), redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Reminder bookkeeping unavailable');
    return response.json();
  }
  try {
    const purpose = await rpc('journal_cloud_claim_reminder_dispatch', {p_dispatch: dispatch});
    if (purpose !== 'subscriber' && purpose !== 'qa') return new Response(null, {status: 403});
    if (purpose === 'subscriber' && !subscriberEnabled) return new Response(null, {status: 503});
    const transport = nodemailer.createTransport({host: 'mail.sifia.app', port: 465, secure: true,
      auth: {user, pass}, tls: {minVersion: 'TLSv1.2'}, connectionTimeout: 10000, greetingTimeout: 10000,
      socketTimeout: 15000, disableFileAccess: true, disableUrlAccess: true});
    if (purpose === 'qa') {
      if (subscriberEnabled || !validMailbox(qaInbox)) return new Response(null, {status: 503});
      const result = await transport.sendMail({
        from: {name: 'Journal by siFia', address: sender},
        to: {name: '', address: qaInbox},
        envelope: {from: sender, to: [qaInbox]},
        messageId: '<' + dispatch + '@sifia.app>',
        subject: '[QA] Journal Cloud recovery email delivery check',
        text: 'This message confirms that the hosted Journal Cloud reminder sender reached this inbox. No action is required.',
      });
      return new Response(null, {status: result.accepted.length === 1 ? 204 : 503});
    }
    const stopAt = Date.now() + 45000;
    for (let n = 0; n < 8 && Date.now() < stopAt; n++) {
      const rows: Claim[] = await rpc('journal_cloud_claim_recovery_email_notice', {p_include_service_ended: true});
      if (!Array.isArray(rows) || rows.length > 1) throw new Error('Invalid reminder claim');
      if (rows.length === 0) break;
      const claim = rows[0];
      if (!uuid.test(claim?.attempt_id)) throw new Error('Invalid reminder attempt');
      const due = Date.parse(claim.deadline);
      let outcome: 'accepted' | 'retry' | 'uncertain' = 'uncertain';
      if ((claim.notice_kind === 'service_ended' || claim.notice_kind === 'final_week') && Number.isFinite(due) && due > Date.now() && validMailbox(claim.email)) {
        try {
          const deadline = new Date(due).toLocaleString('en-GB', {dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC'});
          const firstNotice = claim.notice_kind === 'service_ended';
          const introduction = firstNotice
            ? 'Your Journal Cloud subscription has ended. New cloud backups are paused.'
            : 'Your Journal Cloud recovery period ends within the next seven days.';
          const result = await transport.sendMail({from: {name: 'Journal by siFia', address: sender},
            to: {name: '', address: claim.email}, envelope: {from: sender, to: [claim.email]},
            messageId: '<' + claim.attempt_id + '@sifia.app>', subject: firstNotice
              ? 'Your Journal Cloud subscription has ended'
              : 'Your Journal Cloud backup recovery period is ending',
            text: introduction + '\n\nYou can restore your Journal Cloud backups until ' + deadline + ' UTC.\n\n' +
              'Open Journal by siFia and go to More → Account & Data → Journal Cloud to restore a backup. You can restore during this period without renewing. ' +
              'Entries already saved on your device stay available there.'});
          if (result.accepted.length === 1) outcome = 'accepted';
        } catch (error) {
          outcome = failureOutcome(error);
        }
      }
      if (await rpc('journal_cloud_finish_recovery_email', {p_attempt: claim.attempt_id, p_outcome: outcome}) !== true ||
          outcome !== 'accepted') return new Response(null, {status: 503});
    }
    return new Response(null, {status: 204});
  } catch {
    // Recipient addresses, SMTP replies and credentials stay out of worker responses and logs.
    return new Response(null, {status: 503});
  }
});
