import { matchesSignature, paymentUnavailable, razorpayOrderIdPattern, razorpayPaymentIdPattern } from '../services/payments/razorpay-checkout.js';
import { applyRazorpayEvent, webhookEventKey } from '../services/payments/razorpay-webhook.service.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { log } from '../utils/logger.js';
import { config } from '../config.js';

const supportedEvents = new Set(['payment.captured', 'order.paid', 'payment.authorized', 'payment.failed']);

function rejected(reason) {
    log('debug', 'webhook.razorpay_rejected', { reason });
    return new ApiError(400, 'Invalid Razorpay webhook');
}

export const razorpayWebhook = asyncHandler(async (req, res) => {
    const signature = req.get('X-Razorpay-Signature');
    if (!signature || !Buffer.isBuffer(req.body)) throw rejected('missing_signature_or_raw_body');
    const secret = config().razorpay.webhookSecret;
    if (!secret?.trim()) {
        log('debug', 'webhook.razorpay_rejected', { reason: 'configuration_unavailable' });
        throw paymentUnavailable();
    }
    if (!matchesSignature(req.body, signature, secret)) throw rejected('signature_verification_failed');
    let event;
    try {
        event = JSON.parse(req.body.toString('utf8'));
    } catch {
        throw rejected('invalid_json');
    }
    if (typeof event?.event !== 'string') throw rejected('invalid_event');
    const eventType = supportedEvents.has(event.event) ? event.event : 'unsupported';
    log('debug', 'webhook.razorpay_received', { eventType });

    let providerOrderId, paymentId;
    if (eventType !== 'unsupported') {
        const payment = event.payload?.payment?.entity;
        const order = event.payload?.order?.entity;
        providerOrderId = eventType === 'order.paid' ? order?.id : payment?.order_id;
        paymentId = payment?.id;
        if (!razorpayOrderIdPattern.test(providerOrderId) || (eventType !== 'order.paid' && !payment) ||
            (payment && (!razorpayPaymentIdPattern.test(paymentId) || payment.order_id !== providerOrderId))) {
            throw rejected('invalid_payment_reference');
        }
    }

    const eventKey = webhookEventKey(event.event, providerOrderId, paymentId, req.get('X-Razorpay-Event-Id') ?? event.created_at ?? null);
    const result = await applyRazorpayEvent(eventKey, eventType, providerOrderId, paymentId);
    log('debug', 'webhook.razorpay_applied', { eventType, orderStatus: result.orderStatus, duplicate: result.duplicate });
    res.json(new ApiResponse(200, { received: true }));
});
