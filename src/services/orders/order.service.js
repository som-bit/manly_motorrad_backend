import mongoose from 'mongoose';
import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { log } from '../../utils/logger.js';
import {
    customerOrderFields, fulfillmentSummary, ownerOrderDetail, ownerOrderDetailFields, ownerOrderFields,
    summarizeCustomerOrder, summarizeOwnerOrder
} from '../../utils/order-projections.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';
import { fulfillmentLifecycle } from './fulfillment.state.js';

export { fulfillmentStatuses, paymentStatuses } from '../../models/orders.model.js';

// criteria: validated { status?, fulfillmentStatus?, reconciliationRequired?, cursor?, limit }.
// Orders stored before fulfillment tracking have no status and count as unfulfilled.
export async function listOrdersForOwner({ status, fulfillmentStatus, reconciliationRequired, cursor, limit }) {
    const filter = { ...checkoutOrderFilter };
    if (status !== undefined) filter.status = status;
    if (reconciliationRequired !== undefined) {
        filter.reconciliationRequiredAt = reconciliationRequired ? { $type: 'date' } : null;
    }
    if (fulfillmentStatus !== undefined) {
        filter['fulfillment.status'] = fulfillmentStatus === 'unfulfilled' ? { $in: ['unfulfilled', null] } : fulfillmentStatus;
    }
    if (cursor !== undefined) filter.$or = cursorFilter(cursor, 'Invalid order cursor');
    const rows = await Order.find(filter).select(ownerOrderFields).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return { orders: page.map(summarizeOwnerOrder), nextCursor };
}

async function requireOrder(filter) {
    const order = await Order.findOne(filter).select(ownerOrderDetailFields).lean();
    if (!order) throw new ApiError(404, 'Order not found');
    return order;
}

export async function orderForOwner(orderId) {
    return ownerOrderDetail(await requireOrder({ ...checkoutOrderFilter, _id: orderId }));
}

function fulfillmentConflict(field, code, message) {
    log('debug', 'owner.fulfillment_conflict', { code });
    return new ApiError(409, message, [{ field, message, code }]);
}

const notPaid = () => fulfillmentConflict('order', 'order_not_paid', 'Only paid orders can be fulfilled');
const changed = () => fulfillmentConflict('expectedUpdatedAt', 'fulfillment_changed', 'Order fulfillment changed');
const matchesChanges = (current, changes) => Object.entries(changes).every(([field, value]) => current[field] === value);

// Moves a paid order's fulfillment one step, or edits carrier and tracking.
// expected is the fulfillment updatedAt the owner saw (null before the first
// change); repeating an applied change answers with the order as it is.
// changes: { status, carrier?, trackingNumber? }.
export async function updateFulfillment(orderId, expected, changes) {
    const filter = { ...checkoutOrderFilter, _id: orderId };
    const order = await requireOrder(filter);
    if (order.status !== 'paid') throw notPaid();
    if (await Order.exists({ ...filter, canceledAfterPaymentAt: { $type: 'date' } })) {
        throw fulfillmentConflict('order', 'order_canceled', 'This order was canceled after payment');
    }
    const current = fulfillmentSummary(order, true);
    if (matchesChanges(current, changes)) return ownerOrderDetail(order);
    if ((expected?.toISOString() ?? null) !== current.updatedAt) throw changed();
    if (!fulfillmentLifecycle.canTransition(current.status, changes.status)) {
        throw fulfillmentConflict('status', 'invalid_fulfillment_transition', 'Fulfillment can advance only one step');
    }

    const updatedAt = new Date(Math.max(Date.now(), (expected?.getTime() ?? -1) + 1));
    const notifies = ['shipped', 'delivered'].includes(changes.status);
    const saved = await mongoose.connection.transaction(async session => {
        const result = await fulfillmentLifecycle.transition(order, changes.status, {
            expectedUpdatedAt: expected, fulfillment: { ...current, ...changes, updatedAt }, session
        });
        if (result && notifies) {
            await queueNotifications(`order.${changes.status}`, {
                sourceId: orderId, user: result.user,
                data: { orderRef: shortRef(orderId), linkId: String(orderId), carrier: result.fulfillment?.carrier, trackingNumber: result.fulfillment?.trackingNumber }
            }, session);
        }
        return result;
    });
    if (saved) {
        log('debug', 'owner.fulfillment_updated', { status: changes.status });
        return ownerOrderDetail(saved);
    }
    const latest = await requireOrder(filter);
    if (latest.status !== 'paid') throw notPaid();
    if (matchesChanges(fulfillmentSummary(latest, true), changes)) return ownerOrderDetail(latest);
    throw changed();
}

// A customer's newest checkout orders.
export async function listOrdersForCustomer(userId, limit) {
    const orders = await Order.find({ ...checkoutOrderFilter, user: userId })
        .select(customerOrderFields).sort({ createdAt: -1, _id: -1 }).limit(limit).lean();
    return orders.map(summarizeCustomerOrder);
}
