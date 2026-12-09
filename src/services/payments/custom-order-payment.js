import mongoose from 'mongoose';
import { paymentGateway } from '../../container.js';
import { CustomOrder, paymentStages } from '../../models/custom-order.model.js';
import { ApiError } from '../../utils/api_error.js';
import { log } from '../../utils/logger.js';
import { invalid } from '../../utils/request-validation.js';
import { stageLifecycles } from '../custom-orders/custom-order.state.js';
import {
    paymentUnavailable, providerCall, razorpayOrderIdPattern, razorpayPaymentIdPattern, supportedPaymentAmount
} from './razorpay-checkout.js';
import { paymentOperation } from './payment-operation.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';

// Every transition is one conditional update on the stage's current state, so
// repeated or concurrent verify calls and webhooks apply at most once.
const staleCreationMs = 5 * 60_000;
const payableStates = ['unpaid', 'creating', 'awaiting_payment'];

const customReceipt = (order, stage) => `co_${order._id}_${stage}`;
const field = (stage, key) => `payments.${stage}.${key}`;
const reload = id => CustomOrder.findById(id).lean();

export function customOrderConflict(code, message) {
    log('debug', 'custom_order.conflict', { code });
    return new ApiError(409, message, [{ field: 'customOrder', message, code }]);
}

function requirePayable(order, stage) {
    if (order.status === 'canceled') throw customOrderConflict('order_canceled', 'This order was canceled');
    if (stage === 'balance' && order.payments.advance.state !== 'paid') {
        throw customOrderConflict('advance_unpaid', 'Pay the advance before the balance');
    }
}

function validateRemoteOrder(order, stage, remote) {
    const current = order.payments[stage];
    if (!razorpayOrderIdPattern.test(remote?.id) || (current.razorpayOrderId && current.razorpayOrderId !== remote.id) ||
        remote.receipt !== customReceipt(order, stage) || remote.notes?.kind !== 'custom_order' ||
        remote.notes?.customOrderId !== String(order._id) || remote.notes?.stage !== stage ||
        remote.amount !== current.amountPaise || remote.currency !== 'INR') throw paymentUnavailable();
}

async function linkStage(order, stage, remote) {
    validateRemoteOrder(order, stage, remote);
    const saved = await stageLifecycles[stage].transition(order, 'awaiting_payment', { set: { razorpayOrderId: remote.id } });
    const current = saved ?? await reload(order._id);
    if (current?.payments[stage].razorpayOrderId !== remote.id) throw paymentUnavailable();
    return current;
}

async function flagReconciliation(id) {
    const flagged = await mongoose.connection.transaction(async session => {
        const result = await CustomOrder.updateOne({ _id: id, reconciliationRequiredAt: null },
            { $set: { reconciliationRequiredAt: new Date() } }, { session });
        if (result.modifiedCount) {
            await queueNotifications('payment.reconciliation_needed', {
                sourceId: id, data: { orderRef: shortRef(id), kind: 'custom_order', linkId: String(id) }
            }, session);
        }
        return result.modifiedCount;
    });
    if (flagged) log('warn', 'custom_order.payment_reconciliation_required');
}

// A create claim whose response was lost. Link the provider order if it
// exists. With none after the provider timeout has long passed, the create
// never reached Razorpay and a fresh one is allowed.
async function recoverStage(order, stage, gateway) {
    const receipt = customReceipt(order, stage);
    const result = await providerCall(() => gateway.listOrders({ receipt, count: 2 }));
    const matches = result?.items?.filter(entry => entry.receipt === receipt);
    if (matches?.length === 1) return linkStage(order, stage, matches[0]);
    const startedAt = order.payments[stage].creationStartedAt;
    if (matches?.length === 0 && startedAt && startedAt <= new Date(Date.now() - staleCreationMs)) {
        const reset = await stageLifecycles[stage].transition(order, 'unpaid', {
            match: { [field(stage, 'creationStartedAt')]: startedAt }, set: { creationStartedAt: null }
        });
        log('debug', 'custom_order.payment_creation_reset');
        return reset ?? reload(order._id);
    }
    if (matches?.length > 1) await flagReconciliation(order._id);
    throw paymentUnavailable();
}

// Returns the Razorpay checkout details for a stage, creating its provider
// order once. razorpay is null when the stage needs no payment now.
async function resumeCustomPayment(order, stage) {
    let gateway;
    for (let attempt = 0; attempt < 4; attempt++) {
        if (!order) throw paymentUnavailable();
        requirePayable(order, stage);
        const current = order.payments[stage];
        if (!payableStates.includes(current.state)) return { order, razorpay: null };
        if (!supportedPaymentAmount(current.amountPaise)) throw paymentUnavailable();
        gateway ??= await paymentGateway();
        if (current.keyId && current.keyId !== gateway.keyId) throw paymentUnavailable();
        if (current.state === 'awaiting_payment') {
            log('debug', 'custom_order.razorpay_order_ready', { stage });
            return {
                order,
                razorpay: { keyId: gateway.keyId, razorpayOrderId: current.razorpayOrderId, amountPaise: current.amountPaise, currency: 'INR', stage }
            };
        }
        if (current.state === 'creating') {
            order = await recoverStage(order, stage, gateway);
            continue;
        }
        const now = new Date();
        const claimed = await stageLifecycles[stage].transition(order, 'creating', {
            set: { creationStartedAt: now, keyId: gateway.keyId }
        });
        if (!claimed) {
            order = await reload(order._id);
            continue;
        }
        const receipt = customReceipt(order, stage);
        const remote = await providerCall(() => gateway.createOrder({
            amount: current.amountPaise, currency: 'INR', receipt,
            notes: { kind: 'custom_order', customOrderId: String(order._id), stage }
        }));
        order = await linkStage(claimed, stage, remote);
    }
    throw paymentUnavailable();
}

function validatePayment(order, stage, payment, paymentId) {
    const current = order.payments[stage];
    if (!razorpayPaymentIdPattern.test(payment?.id) || (paymentId && payment.id !== paymentId) ||
        payment.order_id !== current.razorpayOrderId || payment.currency !== 'INR' ||
        payment.amount !== current.amountPaise) throw paymentUnavailable();
    return payment;
}

// Applies an authorized or captured payment. A captured advance also moves
// the order from awaiting_advance to accepted in the same update.
async function applyPayment(order, stage, payment) {
    const now = new Date();
    const captured = payment.status === 'captured';
    const saved = await mongoose.connection.transaction(async session => {
        const result = captured
            ? await stageLifecycles[stage].transition(order, 'paid', {
                anyFrom: true, at: now, set: { razorpayPaymentId: payment.id, paidAt: now }, session
            })
            : await stageLifecycles[stage].transition(order, 'processing', { anyFrom: true, set: { razorpayPaymentId: payment.id }, session });
        if (result && captured) {
            await queueNotifications(`custom_order.${stage}_paid`, {
                sourceId: order._id, user: order.user,
                data: { orderRef: shortRef(order._id), amountPaise: order.payments[stage].amountPaise, stage, linkId: String(order._id) }
            }, session);
        }
        return result;
    });
    if (saved) {
        log('info', 'custom_order.payment_applied', { stage, state: saved.payments[stage].state, status: saved.status });
        return { order: saved };
    }
    const current = await reload(order._id);
    if (!current) throw paymentUnavailable();
    const reached = current.payments[stage].state;
    if (reached === 'paid' || (payment.status === 'authorized' && reached === 'processing')) return { order: current };
    if (current.status === 'canceled') {
        await flagReconciliation(order._id);
        return { order: current, flagged: true };
    }
    throw paymentUnavailable();
}

async function verifyCustomPayment(order, stage, gateway, paymentId) {
    if (order.payments[stage].keyId !== gateway.keyId) throw paymentUnavailable();
    const payment = validatePayment(order, stage, await providerCall(() => gateway.fetchPayment(paymentId)), paymentId);
    if (payment.status !== 'authorized' && payment.status !== 'captured') {
        throw new ApiError(409, 'Payment is not authorized or captured');
    }
    const result = await applyPayment(order, stage, payment);
    if (result.flagged) throw new ApiError(409, 'Payment requires reconciliation');
    return result.order;
}

async function stagePayments(order, stage, gateway) {
    const orderId = order.payments[stage].razorpayOrderId;
    const result = await providerCall(() => gateway.fetchOrderPayments(orderId));
    if (!Array.isArray(result?.items) || result.items.some(payment => payment?.order_id !== orderId)) throw paymentUnavailable();
    return result.items;
}

// A failed attempt returns a processing stage to awaiting_payment only when
// the provider confirms the payment that put it there failed.
async function applyFailure(order, stage, gateway) {
    const current = order.payments[stage];
    if (current.state !== 'processing') return order;
    const payments = await stagePayments(order, stage, gateway);
    if (payments.some(payment => ['authorized', 'captured'].includes(payment.status)) ||
        !payments.some(payment => payment.id === current.razorpayPaymentId && payment.status === 'failed')) return order;
    const saved = await stageLifecycles[stage].transition(order, 'awaiting_payment', {
        match: { [field(stage, 'razorpayPaymentId')]: current.razorpayPaymentId }, set: { razorpayPaymentId: null }
    });
    return saved ?? reload(order._id);
}

// Webhook targets: a stored stage, or the provider order's notes when the
// webhook beats the create response. null when the order is not custom.
export async function findCustomTarget(providerOrderId) {
    const order = await CustomOrder.findOne({ $or: paymentStages.map(stage => ({ [field(stage, 'razorpayOrderId')]: providerOrderId })) }).lean();
    if (!order) return null;
    return { order, stage: paymentStages.find(stage => order.payments[stage].razorpayOrderId === providerOrderId) };
}

export async function customTargetFromRemote(remote) {
    if (remote?.notes?.kind !== 'custom_order') return null;
    const { customOrderId, stage } = remote.notes;
    if (!/^[a-f0-9]{24}$/.test(customOrderId ?? '') || !paymentStages.includes(stage)) return { order: null, stage: null };
    const order = await reload(customOrderId);
    if (!order) return { order: null, stage };
    if (order.payments[stage].razorpayOrderId === remote.id) return { order, stage };
    if (order.payments[stage].state === 'creating') return { order: await linkStage(order, stage, remote), stage };
    // A provider order this stage is not linked to, such as one from a reset
    // create. A payment against it needs a person to look at it.
    return { order, stage, orphan: true };
}

export async function applyCustomEvent({ order, stage, orphan }, eventType, paymentId) {
    if (!order) return null;
    const gateway = await paymentGateway();
    if (orphan) {
        if (paymentId) {
            const payment = await providerCall(() => gateway.fetchPayment(paymentId));
            if (['authorized', 'captured'].includes(payment?.status)) await flagReconciliation(order._id);
        }
        return order.status;
    }
    if (order.payments[stage].keyId !== gateway.keyId) throw paymentUnavailable();
    if (order.payments[stage].state === 'paid') return order.status;
    if (eventType === 'payment.failed') return (await applyFailure(order, stage, gateway)).status;
    let payment;
    if (eventType === 'order.paid' && !paymentId) {
        payment = (await stagePayments(order, stage, gateway)).find(entry => entry.status === 'captured');
        if (!payment) throw paymentUnavailable();
        validatePayment(order, stage, payment);
    } else {
        payment = validatePayment(order, stage, await providerCall(() => gateway.fetchPayment(paymentId)), paymentId);
    }
    if (payment.status !== 'captured' && !(eventType === 'payment.authorized' && payment.status === 'authorized')) {
        if (eventType === 'payment.authorized') return order.status;
        throw paymentUnavailable();
    }
    return (await applyPayment(order, stage, payment)).order.status;
}

const customOperation = work => paymentOperation(work, 'custom_order.payment_operation_unavailable');

// Starts or resumes paying a stage; razorpay is null when nothing is payable.
export function startCustomPayment(order, stage) {
    return customOperation(() => resumeCustomPayment(order, stage));
}

// Checks the Razorpay signature for the stage's provider order, then settles it.
export function confirmCustomPayment(order, stage, razorpayPaymentId, razorpaySignature) {
    return customOperation(async () => {
        const gateway = await paymentGateway();
        if (!gateway.verifySignature(`${order.payments[stage].razorpayOrderId}|${razorpayPaymentId}`, razorpaySignature)) {
            invalid('razorpaySignature', 'Invalid Razorpay payment signature');
        }
        return verifyCustomPayment(order, stage, gateway, razorpayPaymentId);
    });
}
