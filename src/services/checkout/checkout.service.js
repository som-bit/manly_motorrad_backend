import { ApiError } from '../../utils/api_error.js';
import { invalid } from '../../utils/request-validation.js';
import { log } from '../../utils/logger.js';
import { cancelCheckout, resumeCheckout, verifyCheckoutPayment } from '../../utils/checkout-payment.js';
import { matchesSignature, paymentUnavailable, providerCall, razorpayCheckout, reservationDurationMs } from '../../utils/razorpay-checkout.js';
import { evaluatePaymentQuote, existingAttempt, ownedOrder, requireNoActiveOrder, reserveCheckout } from './checkout-orders.js';

// Expected failures pass through; anything else (the provider or the
// database) answers 503 so a customer can retry.
async function paymentOperation(work) {
    try {
        return await work();
    } catch (error) {
        if (error instanceof ApiError) throw error;
        log('warn', 'payment.operation_unavailable');
        throw paymentUnavailable();
    }
}

// The customer's own checkout order, or 404 for anyone else's.
export async function customerCheckoutOrder(userId, orderId, projection) {
    const order = await ownedOrder(userId, orderId, projection);
    if (!order) throw new ApiError(404, 'Order not found');
    return order;
}

// Reserves the cart (or buy-now line) and opens a Razorpay order. A repeat of
// the same attempt key resumes the order it created. inputs: validated
// { addressId, expectedTotalPaise, attemptKey, buyNow, couponCode }.
// Returns { order, razorpay, created }.
export function startCheckout(req, inputs) {
    return paymentOperation(async () => {
        const existing = await existingAttempt(req.user._id, inputs);
        if (existing) return { ...await resumeCheckout(existing), created: false };
        let reservation, gateway;
        try {
            await requireNoActiveOrder(req.user._id);
            await evaluatePaymentQuote(req, inputs);
            const duration = reservationDurationMs();
            gateway = await razorpayCheckout();
            await providerCall(() => gateway.client.orders.all({ count: 1 }));
            reservation = await reserveCheckout(req, inputs, duration, gateway.keyId);
        } catch (error) {
            // Another request with this attempt key may have reserved the cart
            // since the first lookup, including its last available unit.
            const winner = await existingAttempt(req.user._id, inputs);
            if (winner) return { ...await resumeCheckout(winner), created: false };
            throw error;
        }
        const { order, created } = reservation;
        return { ...await resumeCheckout(order, gateway), created };
    });
}

export function resumeCheckoutOrder(order) {
    return paymentOperation(() => resumeCheckout(order));
}

// Checks the Razorpay signature, then settles the payment.
export function verifyCheckoutOrder(order, razorpayPaymentId, razorpaySignature) {
    return paymentOperation(async () => {
        const gateway = await razorpayCheckout();
        const message = [order.payment.razorpayOrderId, razorpayPaymentId].join('|');
        if (!matchesSignature(message, razorpaySignature, gateway.keySecret)) {
            invalid('razorpaySignature', 'Invalid Razorpay payment signature');
        }
        return verifyCheckoutPayment(order, gateway, razorpayPaymentId);
    });
}

export function cancelCheckoutOrder(order) {
    return paymentOperation(() => cancelCheckout(order));
}
