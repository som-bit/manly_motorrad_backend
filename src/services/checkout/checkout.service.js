import { paymentGateway } from '../../container.js';
import { ApiError } from '../../utils/api_error.js';
import { invalid } from '../../utils/request-validation.js';
import { cancelCheckout, resumeCheckout, verifyCheckoutPayment } from '../payments/checkout-payment.js';
import { providerCall, reservationDurationMs } from '../payments/razorpay-checkout.js';
import { paymentOperation } from '../payments/payment-operation.js';
import { setWhatsappOptIn } from '../accounts/whatsapp-consent.service.js';
import { evaluatePaymentQuote, existingAttempt, ownedOrder, requireNoActiveOrder, reserveCheckout } from './checkout-orders.js';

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
export function startCheckout(userId, inputs) {
    return paymentOperation(async () => {
        if (inputs.whatsappOptIn !== undefined) await setWhatsappOptIn(userId, inputs.whatsappOptIn);
        const existing = await existingAttempt(userId, inputs);
        if (existing) return { ...await resumeCheckout(existing), created: false };
        let reservation, gateway;
        try {
            await requireNoActiveOrder(userId);
            await evaluatePaymentQuote(userId, inputs);
            const duration = reservationDurationMs();
            gateway = await paymentGateway();
            await providerCall(() => gateway.listOrders({ count: 1 }));
            reservation = await reserveCheckout(userId, inputs, duration, gateway.keyId);
        } catch (error) {
            // Another request with this attempt key may have reserved the cart
            // since the first lookup, including its last available unit.
            const winner = await existingAttempt(userId, inputs);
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
        const gateway = await paymentGateway();
        const message = [order.payment.razorpayOrderId, razorpayPaymentId].join('|');
        if (!gateway.verifySignature(message, razorpaySignature)) {
            invalid('razorpaySignature', 'Invalid Razorpay payment signature');
        }
        return verifyCheckoutPayment(order, gateway, razorpayPaymentId);
    });
}

export function cancelCheckoutOrder(order) {
    return paymentOperation(() => cancelCheckout(order));
}
