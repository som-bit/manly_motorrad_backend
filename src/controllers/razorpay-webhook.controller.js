import { createHash } from 'node:crypto';
import { Order, checkoutOrderFilter } from '../models/orders.model.js';
import { PaymentEvent } from '../models/payment-event.model.js';
import {
    checkoutTransaction, ensureCheckoutIndexes, logOrderTransition, orderById, transitionOrder
} from '../services/checkout/checkout-orders.js';
import {
    fetchOrderPayments, fetchProviderPayment, flagLatePayment, linkProviderOrder, validateProviderPayment
} from '../utils/checkout-payment.js';
import {
    matchesSignature, paymentUnavailable, providerCall, razorpayCheckout, razorpayOrderIdPattern, razorpayPaymentIdPattern
} from '../utils/razorpay-checkout.js';
import { applyCustomEvent, customTargetFromRemote, findCustomTarget } from '../utils/custom-order-payment.js';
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

// Resolves a provider order to a checkout order or, with custom set, to a
// custom-order payment stage.
async function resolveOrder(gateway, providerOrderId) {
    const stored = await Order.findOne({
        ...checkoutOrderFilter, 'payment.provider': 'razorpay', 'payment.razorpayOrderId': providerOrderId
    }).lean();
    if (stored) return { order: stored };
    const custom = await findCustomTarget(providerOrderId);
    if (custom) return { custom };

    // A webhook can beat the create response, including after a lost response.
    // Retrieve the provider order and bind only to our durable create claim.
    const remote = await providerCall(() => gateway.client.orders.fetch(providerOrderId));
    if (remote?.id !== providerOrderId) throw paymentUnavailable();
    const fromNotes = await customTargetFromRemote(remote);
    if (fromNotes) return { custom: fromNotes };
    return { order: await checkoutOrderFromRemote(gateway, remote, providerOrderId) };
}

async function checkoutOrderFromRemote(gateway, remote, providerOrderId) {
    const receipt = remote.receipt;
    if (typeof receipt !== 'string' || !/^[a-f0-9]{24}$/.test(receipt) || remote.notes?.orderId !== receipt) return null;
    const order = await orderById(receipt);
    if (!order || order.payment?.provider !== 'razorpay') return null;
    if (order.payment.keyId !== gateway.keyId) throw paymentUnavailable();
    if (order.payment.razorpayOrderId === providerOrderId) return order;
    if (order.creationState !== 'creating') throw paymentUnavailable();
    return linkProviderOrder(order, remote);
}

async function observePayment(order, gateway, eventType, paymentId) {
    if (eventType === 'payment.failed' || !paymentId) {
        const payments = await fetchOrderPayments(order, gateway);
        if (eventType === 'order.paid') {
            const captured = payments.find(payment => payment.status === 'captured');
            if (!captured) throw paymentUnavailable();
            return validateProviderPayment(order, captured);
        }
        if (payments.some(payment => payment.status === 'authorized' || payment.status === 'captured')) return null;
        // Only downgrade a processing order when the provider confirms the
        // failure of the payment that put it into processing.
        if (order.status === 'payment_processing' && !payments.some(payment =>
            payment.id === order.payment.razorpayPaymentId && payment.status === 'failed')) return null;
        return { status: 'failed' };
    }
    const payment = await fetchProviderPayment(order, gateway, paymentId);
    if (payment.status === 'captured') return payment;
    if (eventType !== 'payment.authorized') throw paymentUnavailable();
    return payment.status === 'authorized' ? payment : null;
}

async function commitEvent(eventKey, order, payment) {
    return checkoutTransaction(async session => {
        const handled = await PaymentEvent.findById(eventKey).session(session).lean();
        if (handled) return { duplicate: true, orderStatus: handled.orderStatus };
        let saved, flagged;
        if (order?.status === 'canceled' && ['captured', 'authorized'].includes(payment?.status)) {
            flagged = await flagLatePayment(order, session);
        } else if (order && !['paid', 'canceled'].includes(order.status) && payment) {
            const status = { captured: 'paid', authorized: 'payment_processing', failed: 'pending_payment' }[payment.status];
            saved = await transitionOrder(order, status, { session, paymentId: payment.id });
            if (!saved) return { stale: true };
        }
        const orderStatus = saved?.status ?? order?.status ?? null;
        await PaymentEvent.create([{ _id: eventKey, handledAt: new Date(), orderStatus }], { session });
        return { duplicate: false, orderStatus, saved, flagged };
    });
}

async function handleEvent(eventKey, eventType, providerOrderId, paymentId) {
    let gateway;
    for (let attempt = 0; attempt < 4; attempt++) {
        const handled = await PaymentEvent.findById(eventKey).lean();
        if (handled) return { duplicate: true, orderStatus: handled.orderStatus };
        let order, payment;
        if (providerOrderId) {
            gateway ??= await razorpayCheckout();
            const target = await resolveOrder(gateway, providerOrderId);
            if (target.custom) return handleCustomEvent(eventKey, eventType, target.custom, paymentId);
            order = target.order;
            if (order && order.status !== 'paid') payment = await observePayment(order, gateway, eventType, paymentId);
        }
        const result = await commitEvent(eventKey, order, payment);
        if (result.stale) continue;
        if (result.flagged) log('warn', 'checkout.payment_reconciliation_required');
        if (result.saved) logOrderTransition(order, result.saved);
        return result;
    }
    throw paymentUnavailable();
}

// Custom-order transitions are idempotent single-document updates, so the
// event is recorded after applying; a replay before the record re-applies
// harmlessly.
async function handleCustomEvent(eventKey, eventType, target, paymentId) {
    const orderStatus = await applyCustomEvent(target, eventType, paymentId);
    try {
        await PaymentEvent.create({ _id: eventKey, handledAt: new Date(), orderStatus });
    } catch (error) {
        if (error?.code !== 11000) throw error;
        return { duplicate: true, orderStatus };
    }
    return { duplicate: false, orderStatus };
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

    // Scope the unsigned event header to the signed event identity so a reused
    // header cannot suppress a different payment or event type.
    const eventKey = createHash('sha256').update(JSON.stringify([
        event.event, providerOrderId, paymentId, req.get('X-Razorpay-Event-Id') ?? event.created_at ?? null
    ])).digest('hex');
    let result;
    try {
        await ensureCheckoutIndexes();
        result = await handleEvent(eventKey, eventType, providerOrderId, paymentId);
    } catch (error) {
        const handled = error?.code === 11000 && await PaymentEvent.findById(eventKey).lean();
        if (!handled) {
            log('debug', 'webhook.razorpay_rejected', { reason: 'verification_or_application_failed' });
            throw paymentUnavailable();
        }
        result = { duplicate: true, orderStatus: handled.orderStatus };
    }
    log('debug', 'webhook.razorpay_applied', { eventType, orderStatus: result.orderStatus, duplicate: result.duplicate });
    res.json(new ApiResponse(200, { received: true }));
});
