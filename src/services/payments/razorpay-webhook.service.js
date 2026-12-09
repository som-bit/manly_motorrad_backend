import { paymentGateway } from '../../container.js';
import { createHash } from 'node:crypto';
import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { PaymentEvent } from '../../models/payment-event.model.js';
import {
    checkoutTransaction, ensureCheckoutIndexes, logOrderTransition, orderById, transitionOrder
} from '../checkout/checkout-orders.js';
import {
    fetchOrderPayments, fetchProviderPayment, flagLatePayment, linkProviderOrder, validateProviderPayment
} from './checkout-payment.js';
import { paymentUnavailable, providerCall } from './razorpay-checkout.js';
import { applyCustomEvent, customTargetFromRemote, findCustomTarget } from './custom-order-payment.js';
import { errorKind, log } from '../../utils/logger.js';

// Applies verified Razorpay webhook events to checkout orders and custom-order
// payment stages. Each event is recorded once in PaymentEvent (idempotency).

// Scope the unsigned event header to the signed event identity so a reused
// header cannot suppress a different payment or event type.
export function webhookEventKey(eventName, providerOrderId, paymentId, eventId) {
    return createHash('sha256').update(JSON.stringify([eventName, providerOrderId, paymentId, eventId])).digest('hex');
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
    const remote = await providerCall(() => gateway.fetchOrder(providerOrderId));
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
            gateway ??= await paymentGateway();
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

// Returns { duplicate, orderStatus }. A failure that is not a duplicate
// answers 503 so Razorpay retries.
export async function applyRazorpayEvent(eventKey, eventType, providerOrderId, paymentId) {
    try {
        await ensureCheckoutIndexes();
        return await handleEvent(eventKey, eventType, providerOrderId, paymentId);
    } catch (error) {
        const handled = error?.code === 11000 && await PaymentEvent.findById(eventKey).lean();
        if (!handled) {
            log('warn', 'webhook.razorpay_rejected', { reason: 'verification_or_application_failed', kind: errorKind(error) });
            throw paymentUnavailable();
        }
        return { duplicate: true, orderStatus: handled.orderStatus };
    }
}
