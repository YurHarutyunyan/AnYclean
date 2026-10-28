// Sending email (password reset codes). Production uses Resend's HTTP API (RESEND_API_KEY + EMAIL_FROM, an address on
// a domain verified with Resend); without a key the message is printed in the server log, like sign-in codes.
import { HttpError } from '../errors';

export type EmailSender = {
  name: 'resend' | 'dev';
  send: (to: string, subject: string, text: string) => Promise<void>;
};

/** Development: prints the message in the server log instead of sending it. */
export const devEmailSender: EmailSender = {
  name: 'dev',
  send: async (to, subject, text) => console.log(`Email to ${to}: ${subject}\n${text}`),
};

/** Resend gets this long to answer. */
export const EMAIL_TIMEOUT_MS = 10_000;

export function resendSender(
  apiKey: string,
  from: string,
  { fetch: doFetch = globalThis.fetch, timeoutMs = EMAIL_TIMEOUT_MS }: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): EmailSender {
  return {
    name: 'resend',
    send: async (to, subject, text) => {
      const res = await doFetch('https://api.resend.com/emails', {
        signal: AbortSignal.timeout(timeoutMs),
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [to], subject, text }),
      }).catch(() => null);
      if (!res?.ok) {
        console.error('Email send failed:', res ? `${res.status} ${await res.text().catch(() => '')}` : 'no response');
        throw new HttpError(502, 'email_send_failed');
      }
    },
  };
}
