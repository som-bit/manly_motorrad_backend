import { Order, activeOrderFilter } from '../models/orders.model.js';
import { ensureCheckoutIndexes } from './checkout-orders.js';
import { cancelCheckout } from './checkout-payment.js';
import { log } from './logger.js';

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

export function startCheckoutExpiration() {
    let running;
    function tick() {
        if (running) return;
        running = sweepExpiredReservations()
            .catch(() => log('warn', 'payment.expiry_sweep_unavailable'))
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
