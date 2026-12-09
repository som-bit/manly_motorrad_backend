import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { ownerOrderDetailFields } from '../../utils/order-projections.js';
import { defineLifecycle } from '../lifecycle.js';

// Fulfillment of a paid, not-canceled order: one step forward at a time. A
// same-status change edits only the carrier or tracking number. A stored null
// reads as unfulfilled (orders paid before fulfillment existed).
//
// The write is a compare-and-set on the stored fulfillment (status, carrier,
// tracking number and the owner's expected updatedAt). ctx.fulfillment is the
// whole new fulfillment subdocument.
export const fulfillmentLifecycle = defineLifecycle({
    name: 'fulfillment',
    model: Order,
    field: 'fulfillment.status',
    current: order => order.fulfillment?.status ?? 'unfulfilled',
    stored: order => order.fulfillment?.status ?? null,
    transitions: {
        unfulfilled: ['unfulfilled', 'packed'],
        packed: ['packed', 'shipped'],
        shipped: ['shipped', 'delivered'],
        delivered: ['delivered']
    },
    match: (order, to, { expectedUpdatedAt }) => ({
        ...checkoutOrderFilter, status: 'paid', canceledAfterPaymentAt: null,
        'fulfillment.carrier': order.fulfillment?.carrier ?? null,
        'fulfillment.trackingNumber': order.fulfillment?.trackingNumber ?? null,
        'fulfillment.updatedAt': expectedUpdatedAt
    }),
    update: (order, to, { fulfillment }) => ({ $set: { fulfillment } }),
    writeOptions: { runValidators: true },
    select: `${ownerOrderDetailFields} user`
});
