import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { log } from '../utils/logger.js';
import { config } from '../config.js';
import { matchesSignature } from '../services/payments/razorpay-checkout.js';
import { applyWhatsappWebhook } from '../services/notifications/whatsapp-webhook.service.js';

const digest = value => createHash('sha256').update(String(value)).digest();
const rejected = reason => {
    log('debug', 'webhook.whatsapp_rejected', { reason });
    return new ApiError(403, 'Invalid WhatsApp webhook');
};

// Meta's one-time handshake: echo hub.challenge as plain text when the verify token matches.
export function verifyWhatsappWebhook(req, res) {
    const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
    const expected = config().whatsapp.verifyToken;
    if (!expected || mode !== 'subscribe' || typeof token !== 'string' || !timingSafeEqual(digest(token), digest(expected))) {
        throw rejected('verification_failed');
    }
    if (typeof challenge !== 'string' || !/^[\w-]{1,200}$/.test(challenge)) throw rejected('invalid_challenge');
    res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }).send(challenge);
}

export const receiveWhatsappWebhook = asyncHandler(async (req, res) => {
    const secret = config().whatsapp.appSecret;
    const header = req.get('X-Hub-Signature-256');
    if (!secret || !Buffer.isBuffer(req.body)) throw rejected('configuration_or_body_unavailable');
    const signature = /^sha256=([0-9a-f]{64})$/i.exec(header ?? '')?.[1];
    if (!signature || !matchesSignature(req.body, signature, secret)) throw rejected('signature_verification_failed');
    let payload;
    try {
        payload = JSON.parse(req.body.toString('utf8'));
    } catch {
        throw rejected('invalid_json');
    }
    if (payload?.object === 'whatsapp_business_account') await applyWhatsappWebhook(payload);
    res.json(new ApiResponse(200, { received: true }));
});
