import { paymentGateway } from '../../container.js';
import { Order, activeOrderFilter } from '../../models/orders.model.js';
import { checkoutTransaction, ensureCheckoutIndexes, logOrderTransition, transitionOrder, versionFilter } from './checkout-orders.js';
import { cancelCheckout, fetchOrderPayments, validateProviderPayment } from '../payments/checkout-payment.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';
import { errorKind, log } from '../../utils/logger.js';
import { isMongoError, mongoErrorFields } from '../../utils/mongo-errors.js';

const sweepIntervalMs = 60_000;
const sweepLeaseMs = 5 * sweepIntervalMs;
const reconciliationBackoffMs = 60 * sweepIntervalMs;
const batchSize = 10;

// A person must look at this order: back it off so the sweep stops retrying it every lease.
async function flagForReconciliation(order, reason) {
    const first = await checkoutTransaction(async session => {
        const result = await Order.updateOne({ ...versionFilter(order), status: order.status, reservationState: 'reserved' }, [{
            $set: {
                reconciliationRequiredAt: { $ifNull: ['$reconciliationRequiredAt', '$$NOW'] },
                nextSweepAt: new Date(Date.now() + reconciliationBackoffMs)
            }
        }], { session, updatePipeline: true });
        const flagged = result.modifiedCount > 0 && !order.reconciliationRequiredAt;
        if (flagged) {
            await queueNotifications('payment.reconciliation_needed', {
                sourceId: order._id, data: { orderRef: shortRef(order._id), kind: 'order', linkId: String(order._id) }
            }, session);
        }
        return flagged;
    });
    if (first) {
        log('warn', 'checkout.payment_reconciliation_required', { source: 'expiry_sweep', reason });
    }
}

async function settleCapture(order, captured) {
    let payment;
    try {
        payment = validateProviderPayment(order, captured);
    } catch {
        return flagForReconciliation(order, 'capture_mismatch');
    }
    const saved = await checkoutTransaction(session =>
        transitionOrder(order, 'paid', { session, paymentId: payment.id }));
    if (saved) logOrderTransition(order, saved);
}

async function releaseFailedReservation(order) {
    const saved = await checkoutTransaction(session => transitionOrder(order, 'canceled', { session }));
    if (!saved) return;
    logOrderTransition(order, saved);
    log('debug', 'order.canceled', { expired: true, reason: 'payment_failed' });
}

async function settleCapturedReservation(order) {
    const gateway = await paymentGateway();
    const payments = await fetchOrderPayments(order, gateway);
    const captured = payments.find(payment => payment.status === 'captured');
    if (captured) return settleCapture(order, captured);
    // Created or authorized payments can still capture: keep the lease and retry.
    if (payments.some(({ status }) => status === 'created' || status === 'authorized')) return;
    if (payments.length > 0 && payments.every(({ status }) => status === 'failed')) return releaseFailedReservation(order);
    return flagForReconciliation(order, 'no_capturable_payment');
}

export async function sweepExpiredReservations() {
    const cutoff = new Date();
    const eligible = {
        ...activeOrderFilter, 'payment.provider': 'razorpay',
        expiresAt: { $lte: cutoff }, nextSweepAt: { $lte: cutoff },
        $or: [{ status: 'pending_payment' }, { status: 'payment_processing', creationState: 'linked' }]
    };
    const result = { attempted: 0, failed: 0 };
    if (!await Order.exists(eligible)) return result;
    await ensureCheckoutIndexes();
    for (let count = 0; count < batchSize; count++) {
        const order = await Order.findOneAndUpdate(eligible, {
            $set: { nextSweepAt: new Date(Date.now() + sweepLeaseMs) }
        }, { returnDocument: 'after', sort: { nextSweepAt: 1, _id: 1 } }).lean();
        if (!order) break;
        result.attempted++;
        try {
            if (order.status === 'payment_processing') await settleCapturedReservation(order);
            else await cancelCheckout(order, { expiring: true });
        } catch (error) {
            if (error.statusCode === 409) continue;
            result.failed++;
            log('warn', 'payment.expiry_settlement_failed', { orderStatus: order.status, ...sweepFailureFields(error) });
        }
    }
    return result;
}

function sweepFailureFields(error) {
    if (isMongoError(error)) return { reason: 'database_error', ...mongoErrorFields(error) };
    if (typeof error?.reason === 'string') return { reason: error.reason, ...error.mongo };
    return { reason: 'unexpected_error', kind: errorKind(error) };
}

// The sweep retries every minute. Warn once per distinct cause, again every 15 minutes
// while it persists, and once on recovery: a sweep that settled orders without a failure.
export function sweepHealthReporter({ now = Date.now, repeatMs = 15 * sweepIntervalMs } = {}) {
    let lastFailure;
    let warnedAt = 0;
    let consecutiveFailures = 0;
    return {
        failed(error) {
            consecutiveFailures++;
            const fields = sweepFailureFields(error);
            const failure = JSON.stringify(fields);
            const repeated = failure === lastFailure;
            if (repeated && now() - warnedAt < repeatMs) return;
            lastFailure = failure;
            warnedAt = now();
            log('warn', 'payment.expiry_sweep_unavailable', { ...fields, consecutiveFailures, ...(repeated && { repeated }) });
        },
        succeeded({ attempted, failed }) {
            if (!attempted || failed) return;
            consecutiveFailures = 0;
            if (!lastFailure) return;
            lastFailure = undefined;
            log('info', 'payment.expiry_sweep_recovered');
        }
    };
}

export function startCheckoutExpiration() {
    let running;
    const health = sweepHealthReporter();
    function tick() {
        if (running) return;
        running = sweepExpiredReservations()
            .then(health.succeeded, health.failed)
            .finally(() => { running = undefined; });
    }
    const timer = setInterval(tick, sweepIntervalMs);
    timer.unref();
    tick();
    return async () => {
        clearInterval(timer);
        await running;
    };
}
