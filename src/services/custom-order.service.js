import { CustomOrder, productionStatuses, settledStageStates } from '../models/custom-order.model.js';
import { ApiError } from '../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../utils/cursor-page.js';
import { customOrderConflict } from '../utils/custom-order-payment.js';
import { ownerCustomOrder, ownerCustomOrderSummary } from '../utils/custom-order-projections.js';
import { log } from '../utils/logger.js';

// accepted is reached only by paying the advance; the owner moves the order
// on from there one step at a time.
const sequence = ['accepted', ...productionStatuses];
const withCustomer = (query, detail) => query.populate('user', detail ? 'fullname email phone' : 'fullname').lean();
const balanceSettled = { 'payments.balance.state': { $in: settledStageStates } };

function balanceFilter(balanceDue) {
    if (balanceDue === undefined) return [];
    const due = { 'payments.balance.state': { $nin: settledStageStates }, status: { $ne: 'canceled' } };
    return [balanceDue ? due : { $or: [balanceSettled, { status: 'canceled' }] }];
}

export async function listCustomOrdersForOwner({ status, balanceDue, cursor, limit }) {
    const conditions = balanceFilter(balanceDue);
    if (status !== undefined) conditions.push({ status });
    if (cursor !== undefined) conditions.push({ $or: cursorFilter(cursor) });
    const filter = conditions.length ? { $and: conditions } : {};
    const rows = await withCustomer(CustomOrder.find(filter).sort(newestFirst).limit(limit + 1), false);
    const { page, nextCursor } = cursorPage(rows, limit);
    log('debug', 'owner.custom_orders_listed', { resultCount: page.length, filtered: status !== undefined || balanceDue !== undefined });
    return { customOrders: page.map(ownerCustomOrderSummary), nextCursor };
}

async function requireCustomOrder(id) {
    const order = await withCustomer(CustomOrder.findById(id), true);
    if (!order) throw new ApiError(404, 'Custom order not found');
    return order;
}

export async function getCustomOrderForOwner(id) {
    return ownerCustomOrder(await requireCustomOrder(id));
}

const sameShipment = (order, change) =>
    order.shipment?.carrier === change.carrier && order.shipment?.trackingNumber === change.trackingNumber;

// Returns null when the order already has this status, or the conditional
// update that moves it there. The filter repeats every gate so a concurrent
// change cannot slip past one.
function plannedUpdate(order, change) {
    if (order.status === 'canceled') throw customOrderConflict('order_canceled', 'This order was canceled');
    if (order.status === change.status) {
        if (change.status !== 'shipped' || sameShipment(order, change)) return null;
        throw customOrderConflict('invalid_status_transition', 'This order has already shipped');
    }
    if (order.status === 'awaiting_advance') throw customOrderConflict('advance_unpaid', 'Pay the advance before production');
    if (sequence.indexOf(change.status) !== sequence.indexOf(order.status) + 1) {
        throw customOrderConflict('invalid_status_transition', 'Production status can advance only one step');
    }
    if (order.payments.advance.state !== 'paid') throw customOrderConflict('advance_unpaid', 'Pay the advance before production');
    const filter = { _id: order._id, status: order.status, 'payments.advance.state': 'paid' };
    const set = { status: change.status };
    const now = new Date();
    if (change.status === 'shipped') {
        if (!settledStageStates.includes(order.payments.balance.state)) {
            throw customOrderConflict('balance_unpaid', 'Pay the balance before shipping');
        }
        Object.assign(filter, balanceSettled);
        set.shipment = { carrier: change.carrier, trackingNumber: change.trackingNumber, shippedAt: now, deliveredAt: null };
    }
    if (change.status === 'delivered') set['shipment.deliveredAt'] = now;
    return { filter, set };
}

// change: { status, carrier, trackingNumber }; carrier and tracking only for shipped.
export async function advanceCustomOrderStatus(id, change) {
    const order = await requireCustomOrder(id);
    const update = plannedUpdate(order, change);
    if (!update) return ownerCustomOrder(order);
    const saved = await withCustomer(CustomOrder.findOneAndUpdate(update.filter, { $set: update.set }, { new: true, runValidators: true }), true);
    if (saved) {
        log('info', 'owner.custom_order_status_updated', { status: saved.status });
        return ownerCustomOrder(saved);
    }
    const latest = await requireCustomOrder(id);
    if (!plannedUpdate(latest, change)) return ownerCustomOrder(latest);
    throw customOrderConflict('custom_order_changed', 'The custom order changed; reload it and try again');
}
