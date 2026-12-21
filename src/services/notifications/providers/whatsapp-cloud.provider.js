import { whatsappDigits } from '../whatsapp-number.js';
import { renderWhatsapp } from '../whatsapp-templates.js';
import { skipReasonFor } from '../whatsapp-errors.js';

// The Graph API version, pinned in one place.
export const graphVersion = 'v23.0';
const timeoutMs = 10_000;

// Meta WhatsApp Cloud API over fetch (no SDK). Sends an approved utility
// template with its body variables and URL button. A failure throws a bare
// Error that carries only skipReason (for a code that can never succeed) and the
// numeric providerCode: the response body is otherwise never kept or logged.
export function createWhatsappCloudChannel({ token, phoneNumberId, fetchImpl = fetch }) {
    if (!token || !phoneNumberId) throw new Error('WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID are required');
    return {
        name: 'cloud',
        async send({ to, template, data }) {
            const message = renderWhatsapp(template, data);
            const response = await fetchImpl(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    messaging_product: 'whatsapp', to: whatsappDigits(to), type: 'template',
                    template: {
                        name: message.name, language: { code: message.language },
                        components: [
                            { type: 'body', parameters: message.variables.map(text => ({ type: 'text', text })) },
                            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: message.buttonSuffix }] }
                        ]
                    }
                }),
                signal: AbortSignal.timeout(timeoutMs)
            });
            if (!response.ok) {
                const code = Number((await response.json().catch(() => null))?.error?.code);
                throw Object.assign(new Error(`WhatsApp rejected the message (${response.status})`), {
                    skipReason: skipReasonFor(code) ?? undefined, providerCode: Number.isInteger(code) ? code : undefined
                });
            }
            const id = (await response.json())?.messages?.[0]?.id;
            if (typeof id !== 'string' || !id) throw new Error('WhatsApp returned no message id');
            return { providerMessageId: id };
        }
    };
}
