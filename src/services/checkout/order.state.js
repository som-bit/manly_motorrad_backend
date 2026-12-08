import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { defineLifecycle } from '../lifecycle.js';

// Payment status of a checkout order while its stock is reserved. A change is
// a compare-and-set on paymentRevision, status, creationState and a live
// reservation; it moves paymentRevision by exactly 1. Side effects (cart,
// stock, coupon) stay with the caller in checkout-orders.js.
//
// Self-edges are real: a second authorization or a failed payment on a pending
// order records the provider payment id without changing the status.
export const orderLifecycle = defineLifecycle({
    name: 'order',
    model: Order,
    transitions: {
        pending_payment: ['pending_payment', 'payment_processing', 'paid', 'canceled'],
        payment_processing: ['pending_payment', 'payment_processing', 'paid', 'canceled'],
        paid: [],
        canceled: []
    },
    match: order => ({
        ...checkoutOrderFilter, paymentRevision: order.paymentRevision,
        reservationState: 'reserved', creationState: order.creationState
    }),
    update: (order, status, { paymentId }) => {
        const changes = { status };
        if (paymentId) changes['payment.razorpayPaymentId'] = paymentId;
        if (status === 'paid') Object.assign(changes, { reservationState: 'consumed', isPaid: true, paidAt: new Date() });
        if (status === 'canceled') changes.reservationState = 'released';
        return { $set: changes, $inc: { paymentRevision: 1 } };
    }
});
