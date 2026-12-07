import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from './api_error.js';
import { log } from './logger.js';

// This sandbox checkout accepts ₹50 through ₹999,999.99 inclusive.
export function supportedPaymentAmount(paise) {
    return Number.isSafeInteger(paise) && paise >= 5_000 && paise <= 99_999_999;
}

export function paymentUnavailable() {
    return new ApiError(503, 'Payment service temporarily unavailable');
}

export function reservationDurationMs() {
    const minutes = process.env.CHECKOUT_RESERVATION_MINUTES ?? '30';
    if (!/^[1-9][0-9]*$/.test(minutes) || Number(minutes) > 1440) throw paymentUnavailable();
    return Number(minutes) * 60_000;
}

// Disposable test suites inject an in-memory provider client so they never
// contact Razorpay. Production refuses the override.
let testClient = null;
export function setRazorpayClientForTests(client) {
    if (process.env.NODE_ENV === 'production') throw new Error('Razorpay test client is unavailable in production');
    testClient = client;
}

export async function razorpayCheckout() {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!/^rzp_test_[a-zA-Z0-9_-]+$/.test(keyId ?? '') || !keySecret?.trim()) throw paymentUnavailable();
    if (testClient && process.env.NODE_ENV !== 'production') return { client: testClient, keyId, keySecret };
    try {
        const { default: Razorpay } = await import('razorpay');
        return { client: new Razorpay({ key_id: keyId, key_secret: keySecret }), keyId, keySecret };
    } catch {
        throw paymentUnavailable();
    }
}

export async function providerCall(call) {
    let timer;
    try {
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(paymentUnavailable()), 10_000);
            timer.unref();
        });
        return await Promise.race([call(), timeout]);
    } catch {
        log('debug', 'payment.provider_unavailable');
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
