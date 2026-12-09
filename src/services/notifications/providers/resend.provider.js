import { renderEmail } from '../templates.js';

const endpoint = 'https://api.resend.com/emails';
const timeoutMs = 10_000;

// Resend over fetch (no SDK). The notification's idempotency key travels as the
// Idempotency-Key header, so a retry after a lost response cannot send twice.
// A failure throws a bare Error: a provider response can echo recipients, so it
// is never read or logged.
export function createResendChannel({ apiKey, from, fetchImpl = fetch }) {
    if (!apiKey || !from || /[\r\n]/.test(from)) throw new Error('RESEND_API_KEY and NOTIFY_EMAIL_FROM are required');
    return {
        name: 'resend',
        async send({ to, template, data, name, idempotencyKey }) {
            const { subject, html, text } = renderEmail(template, data, { name });
            const response = await fetchImpl(endpoint, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json',
                    ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey })
                },
                body: JSON.stringify({ from, to: [to], subject, html, text }),
                signal: AbortSignal.timeout(timeoutMs)
            });
            if (!response.ok) throw new Error(`Resend rejected the message (${response.status})`);
            const body = await response.json();
            if (typeof body?.id !== 'string') throw new Error('Resend returned no message id');
            return { providerMessageId: body.id };
        }
    };
}
