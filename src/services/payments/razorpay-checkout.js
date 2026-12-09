import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../../utils/api_error.js';
import { errorKind, log } from '../../utils/logger.js';
import { config } from '../../config.js';

// This sandbox checkout accepts ₹50 through ₹999,999.99 inclusive.
export function supportedPaymentAmount(paise) {
    return Number.isSafeInteger(paise) && paise >= 5_000 && paise <= 99_999_999;
}

export function paymentUnavailable() {
    return new ApiError(503, 'Payment service temporarily unavailable');
}

export function reservationDurationMs() {
    const minutes = config().checkout.reservationMinutes ?? '30';
    if (!/^[1-9][0-9]*$/.test(minutes) || Number(minutes) > 1440) throw paymentUnavailable();
    return Number(minutes) * 60_000;
}

// Calls the provider with a 10-second limit. Any failure is logged at warn with
// its type (Timeout when the limit ran out) and answers 503.
export async function providerCall(call) {
    let timer;
    const timedOut = paymentUnavailable();
    try {
        const timeout = new Promise((_resolve, reject) => {
            timer = setTimeout(() => reject(timedOut), 10_000);
            timer.unref();
        });
        return await Promise.race([call(), timeout]);
    } catch (error) {
        log('warn', 'payment.provider_unavailable', { kind: error === timedOut ? 'Timeout' : errorKind(error) });
        throw paymentUnavailable();
    } finally {
        clearTimeout(timer);
    }
}

export function matchesSignature(message, signature, secret) {
    if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) return false;
    const expected = createHmac('sha256', secret).update(message).digest();
    return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

export const razorpayOrderIdPattern = /^order_[a-zA-Z0-9_-]+$/;
export const razorpayPaymentIdPattern = /^pay_[a-zA-Z0-9_-]+$/;
