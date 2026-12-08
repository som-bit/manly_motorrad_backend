import { Order, activeOrderFilter } from '../models/orders.model.js';
import { ensureCheckoutIndexes } from './checkout-orders.js';
import { cancelCheckout } from './checkout-payment.js';
import { errorKind, log } from './logger.js';
import { isMongoError, mongoErrorFields } from './mongo-errors.js';

const sweepIntervalMs = 60_000;
const sweepLeaseMs = 5 * sweepIntervalMs;
const batchSize = 10;

export async function sweepExpiredReservations() {
    const cutoff = new Date();
    const eligible = {
        ...activeOrderFilter, status: 'pending_payment', 'payment.provider': 'razorpay',
        expiresAt: { $lte: cutoff }, nextSweepAt: { $lte: cutoff }
    };
    if (!await Order.exists(eligible)) return;
    await ensureCheckoutIndexes();
    for (let count = 0; count < batchSize; count++) {
        const order = await Order.findOneAndUpdate(eligible, {
            $set: { nextSweepAt: new Date(Date.now() + sweepLeaseMs) }
        }, { new: true, sort: { nextSweepAt: 1, _id: 1 } }).lean();
        if (!order) break;
        try {
            await cancelCheckout(order, { expiring: true });
        } catch (error) {
            if (error.statusCode !== 409) log('debug', 'payment.expiry_retry_required');
        }
    }
}

function sweepFailureFields(error) {
    if (isMongoError(error)) return { reason: 'database_error', ...mongoErrorFields(error) };
    if (typeof error?.reason === 'string') return { reason: error.reason, ...error.mongo };
    return { reason: 'unexpected_error', kind: errorKind(error) };
}

// The sweep retries every minute; warn once per distinct cause, then once on recovery.
export function sweepHealthReporter() {
    let lastFailure;
    return {
        failed(error) {
            const fields = sweepFailureFields(error);
            const failure = JSON.stringify(fields);
            if (failure === lastFailure) return;
            lastFailure = failure;
            log('warn', 'payment.expiry_sweep_unavailable', fields);
        },
        succeeded() {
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
