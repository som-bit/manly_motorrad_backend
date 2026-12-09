import { object, op } from '../helpers.js';

const requestId = { 'X-Request-Id': { schema: { type: 'string', format: 'uuid' } } };
const consent = {
    type: 'boolean',
    description: 'Consent to WhatsApp order and build updates. Opting in binds it to the profile phone (an Indian mobile number is required, else 400); changing the phone ends it. Omit to leave consent unchanged.'
};
const tooMany = [429, 'Too many requests from this client (1200 a minute)'];

const verify = op({
    tag: 'Store', summary: 'WhatsApp webhook verification',
    description: 'Called by Meta when the webhook is registered, not by the storefront. No session, Origin or CSRF marker. With hub.mode=subscribe and a hub.verify_token equal to WHATSAPP_WEBHOOK_VERIFY_TOKEN the response is hub.challenge as plain text; otherwise 403.',
    params: [
        { name: 'hub.mode', in: 'query', required: true, schema: { type: 'string', enum: ['subscribe'] } },
        { name: 'hub.verify_token', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'hub.challenge', in: 'query', required: true, schema: { type: 'string', pattern: '^[\\w-]{1,200}$' } }
    ],
    raw: { description: 'hub.challenge echoed as plain text', headers: requestId, content: { 'text/plain': { schema: { type: 'string' } } } },
    errors: [[403, 'Verification failed'], tooMany]
});

const receive = op({
    tag: 'Store', summary: 'WhatsApp webhook',
    description: 'Called by Meta, not the storefront. No session, Origin or CSRF marker. The raw body (at most 256 KB) must carry a valid X-Hub-Signature-256 (sha256= and an HMAC-SHA256 with WHATSAPP_APP_SECRET). Records delivered, read and failed statuses for messages we sent, by provider message id, and moves them forward only; a failure code that can never succeed (number not on WhatsApp, template not approved) ends the message as skipped. A STOP text reply sets whatsappOptIn to false for every account that opted in with that number. Replays and out-of-order callbacks change nothing. Logs carry counts only.',
    params: [{ name: 'X-Hub-Signature-256', in: 'header', required: true, schema: { type: 'string', pattern: '^sha256=[0-9a-fA-F]{64}$' } }],
    data: object({ received: { type: 'boolean', enum: [true] } }),
    errors: [[403, 'Missing or invalid signature, or invalid JSON'], tooMany]
});
receive.requestBody = {
    required: true,
    content: {
        'application/json': {
            schema: { type: 'object', required: ['object'], properties: { object: { type: 'string' }, entry: { type: 'array', items: { type: 'object' } } } },
            example: { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id: 'wamid.EXAMPLE', status: 'delivered' }] } }] }] }
        }
    }
};

export default {
    paths: { '/api/webhooks/whatsapp': { get: verify, post: receive } },
    patch(spec) {
        const schemas = spec.components.schemas;
        Object.assign(schemas.PublicUser.properties, { whatsappOptIn: { type: 'boolean', description: 'Whether the customer consents to WhatsApp updates.' } });
        if (!schemas.PublicUser.required.includes('whatsappOptIn')) schemas.PublicUser.required.push('whatsappOptIn');
        schemas.CheckoutPaymentInput.properties.whatsappOptIn = consent;
        schemas.EnquiryInput.properties.whatsappOptIn = {
            type: 'string', enum: ['true', 'false'], description: 'Form field. Same consent as the profile field; stored on the customer, not the enquiry.'
        };
        spec.paths['/api/users/register'].post.requestBody.content['application/json'].schema.properties.whatsappOptIn = consent;
        for (const branch of spec.paths['/api/users/me'].patch.requestBody.content['application/json'].schema.oneOf) {
            branch.properties.whatsappOptIn = consent;
        }
    }
};
