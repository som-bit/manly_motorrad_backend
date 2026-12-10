import { paymentGateway } from '../../container.js';
import { performance } from 'node:perf_hooks';
import { Order } from '../../models/orders.model.js';
import {
    checkoutConflict, checkoutTransaction, logOrderTransition, orderById, transitionOrder, versionFilter
} from '../checkout/checkout-orders.js';
import {
    paymentUnavailable, providerCall, razorpayOrderIdPattern, razorpayPaymentIdPattern
} from './razorpay-checkout.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';
import { ApiError } from '../../utils/api_error.js';
import { log } from '../../utils/logger.js';

const durable = { writeConcern: { w: 'majority' } };

const needsCheck = (order, session) => queueNotifications('payment.reconciliation_needed', {
    sourceId: order._id, data: { orderRef: shortRef(order._id), kind: 'order', linkId: String(order._id) }
}, session);

function requirePaymentAccount(order, gateway) {
    if (order.payment?.provider !== 'razorpay' || order.payment.keyId !== gateway.keyId) throw paymentUnavailable();
}

function validateProviderOrder(order, remote) {
    const receipt = String(order._id);
    if (!razorpayOrderIdPattern.test(remote?.id) ||
        (order.payment.razorpayOrderId && order.payment.razorpayOrderId !== remote.id) ||
        remote.receipt !== receipt || remote.notes?.orderId !== receipt ||
        remote.amount !== order.totalPaise || remote.currency !== 'INR') throw paymentUnavailable();
    return remote;
}

export async function linkProviderOrder(order, remote) {
    validateProviderOrder(order, remote);
    const saved = await Order.findOneAndUpdate({
        ...versionFilter(order), creationState: 'creating', reservationState: 'reserved'
    }, {
        $set: { creationState: 'linked', 'payment.razorpayOrderId': remote.id },
        $unset: { reconciliationRequiredAt: '' }, $inc: { paymentRevision: 1 }
    }, { ...durable, returnDocument: 'after' }).lean();
    const current = saved ?? await orderById(order._id);
    if (current?.payment?.razorpayOrderId !== remote.id) throw paymentUnavailable();
    return current;
}

async function recoverProviderOrder(order, gateway) {
    const receipt = String(order._id);
    const result = await providerCall(() => gateway.listOrders({ receipt, count: 2 }));
    const matches = result?.items?.filter(entry => entry.receipt === receipt);
    if (matches?.length === 1) return linkProviderOrder(order, matches[0]);
    // No match is not proof that a previous create failed. Never create a second
    // provider order or release the reservation while this request is ambiguous.
    if (!order.reconciliationRequiredAt) {
        const flagged = await checkoutTransaction(async session => {
            const result = await Order.updateOne({
                ...versionFilter(order), creationState: 'creating', reconciliationRequiredAt: null
            }, { $set: { reconciliationRequiredAt: new Date() } }, { session });
            if (result.modifiedCount) await needsCheck(order, session);
            return result.modifiedCount;
        });
        if (flagged) log('warn', 'checkout.payment_reconciliation_required');
    }
    const latest = await orderById(order._id);
    if (latest?.creationState === 'linked' && matches?.length === 0) return latest;
    throw paymentUnavailable();
}

export async function resumeCheckout(order, gateway) {
    if (order.status !== 'pending_payment' || order.expiresAt <= new Date()) return { order, razorpay: null };
    const started = performance.now();
    gateway ??= await paymentGateway();
    requirePaymentAccount(order, gateway);

    let reused = true;
    if (order.creationState === 'not_started') {
        const now = new Date();
        const claimed = await Order.findOneAndUpdate({
            ...versionFilter(order), creationState: 'not_started', status: 'pending_payment',
            reservationState: 'reserved', expiresAt: { $gt: now }
        }, {
            $set: { creationState: 'creating', creationStartedAt: now }, $inc: { paymentRevision: 1 }
        }, { ...durable, returnDocument: 'after' }).lean();
        if (claimed) {
            reused = false;
            const receipt = String(order._id);
            const remote = await providerCall(() => gateway.createOrder({
                amount: order.totalPaise, currency: 'INR', receipt, notes: { orderId: receipt }
            }));
            order = await linkProviderOrder(claimed, remote);
        } else {
            order = await orderById(order._id);
        }
    }
    if (!order) throw paymentUnavailable();
    if (order.creationState === 'creating') order = await recoverProviderOrder(order, gateway);
    if (order.status !== 'pending_payment' || order.expiresAt <= new Date()) return { order, razorpay: null };
    if (order.creationState !== 'linked' || !order.payment.razorpayOrderId) throw paymentUnavailable();
    log('debug', 'checkout.razorpay_order_ready', { reused, durationMs: Math.round(performance.now() - started) });
    return {
        order,
        razorpay: {
            keyId: gateway.keyId, razorpayOrderId: order.payment.razorpayOrderId,
            amountPaise: order.totalPaise, currency: 'INR'
        }
    };
}

export function validateProviderPayment(order, payment, paymentId) {
    if (!razorpayPaymentIdPattern.test(payment?.id) || (paymentId && payment.id !== paymentId) ||
        payment.order_id !== order.payment?.razorpayOrderId ||
        payment.currency !== 'INR' || payment.amount !== order.totalPaise) throw paymentUnavailable();
    return payment;
}

export async function fetchProviderPayment(order, gateway, paymentId) {
    requirePaymentAccount(order, gateway);
    const payment = await providerCall(() => gateway.fetchPayment(paymentId));
    return validateProviderPayment(order, payment, paymentId);
}

export async function fetchOrderPayments(order, gateway) {
    requirePaymentAccount(order, gateway);
    const orderId = order.payment.razorpayOrderId;
    if (!razorpayOrderIdPattern.test(orderId)) throw paymentUnavailable();
    const result = await providerCall(() => gateway.fetchOrderPayments(orderId));
    if (!Array.isArray(result?.items) || (result.count !== undefined && result.count !== result.items.length)) {
        throw paymentUnavailable();
    }
    for (const payment of result.items) {
        if (payment?.order_id !== orderId || !['created', 'authorized', 'captured', 'refunded', 'failed'].includes(payment.status)) {
            throw paymentUnavailable();
        }
    }
    return result.items;
}

export async function flagLatePayment(order, session) {
    const flagged = await Order.updateOne({
        ...versionFilter(order), status: 'canceled', reconciliationRequiredAt: null
    }, { $set: { reconciliationRequiredAt: new Date() } }, { session });
    if (flagged.modifiedCount) await needsCheck(order, session);
    return flagged.modifiedCount > 0;
}

export async function verifyCheckoutPayment(order, gateway, paymentId) {
    for (let attempt = 0; attempt < 4; attempt++) {
        const payment = await fetchProviderPayment(order, gateway, paymentId);
        if (payment.status !== 'authorized' && payment.status !== 'captured') {
            throw new ApiError(409, 'Payment is not authorized or captured');
        }
        if (order.status === 'paid') return order;
        if (order.status === 'canceled') {
            const flagged = await checkoutTransaction(session => flagLatePayment(order, session));
            if (flagged) log('warn', 'checkout.payment_reconciliation_required');
            throw new ApiError(409, 'Payment requires reconciliation');
        }
        const status = payment.status === 'captured' ? 'paid' : 'payment_processing';
        const saved = await checkoutTransaction(session =>
            transitionOrder(order, status, { session, paymentId: payment.id }));
        if (saved) {
            logOrderTransition(order, saved);
            return saved;
        }
        order = await orderById(order._id);
        if (!order) throw paymentUnavailable();
    }
    throw paymentUnavailable();
}

export async function cancelCheckout(order, { expiring = false } = {}) {
    let gateway;
    for (let attempt = 0; attempt < 4; attempt++) {
        if (order.status === 'canceled') return order;
        if (order.status !== 'pending_payment' || order.payment?.provider !== 'razorpay') {
            throw checkoutConflict('order_not_cancelable', order._id);
        }
        if (order.creationState !== 'not_started') {
            gateway ??= await paymentGateway();
            requirePaymentAccount(order, gateway);
            if (order.creationState === 'creating') order = await recoverProviderOrder(order, gateway);
            if (order.status === 'canceled') return order;
            if (order.status !== 'pending_payment') throw checkoutConflict('order_not_cancelable', order._id);
            const payments = await fetchOrderPayments(order, gateway);
            if (payments.some(({ status }) => ['authorized', 'captured', 'refunded'].includes(status))) {
                throw checkoutConflict('order_not_cancelable', order._id);
            }
        }
        // A payment observation or create claim that wins this revision must
        // invalidate the cancellation check. Late external payments never reopen
        // a released reservation and are flagged by verification/the webhook.
        const saved = await checkoutTransaction(session => transitionOrder(order, 'canceled', { session }));
        if (saved) {
            logOrderTransition(order, saved);
            log('debug', 'order.canceled', { expired: expiring });
            return saved;
        }
        order = await orderById(order._id);
        if (!order) throw paymentUnavailable();
    }
    throw paymentUnavailable();
}
