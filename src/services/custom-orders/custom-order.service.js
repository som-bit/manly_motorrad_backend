import mongoose from 'mongoose';
import {
    CustomOrder, cancelableCustomOrderStatuses, maxCustomOrderNotes, productionStatuses, settledStageStates
} from '../../models/custom-order.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { customOrderConflict } from '../payments/custom-order-payment.js';
import { customerCustomOrder, ownerCustomOrder, ownerCustomOrderSummary } from '../../utils/custom-order-projections.js';
import { log } from '../../utils/logger.js';
import { escapeRegex } from '../../utils/request-validation.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';
import { recordAudit } from '../owner/audit.service.js';
import { customOrderLifecycle, productionGates } from './custom-order.state.js';

export { customOrderStatuses, paymentStages, productionStatuses } from '../../models/custom-order.model.js';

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

export async function listCustomOrdersForOwner({ status, balanceDue, reconciliationRequired, q, cursor, limit }) {
    const conditions = balanceFilter(balanceDue);
    if (status !== undefined) conditions.push({ status });
    if (reconciliationRequired !== undefined) {
        conditions.push({ reconciliationRequiredAt: reconciliationRequired ? { $type: 'date' } : null });
    }
    if (q !== undefined) {
        const pattern = new RegExp(escapeRegex(q), 'i');
        conditions.push({ $or: [{ part: pattern }, { 'bike.modelName': pattern }] });
    }
    if (cursor !== undefined) conditions.push({ $or: cursorFilter(cursor) });
    const filter = conditions.length ? { $and: conditions } : {};
    const rows = await withCustomer(CustomOrder.find(filter).sort(newestFirst).limit(limit + 1), false);
    const { page, nextCursor } = cursorPage(rows, limit);
    log('debug', 'owner.custom_orders_listed', { resultCount: page.length, filtered: conditions.length > 0 });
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

// Returns null when the order already has this status, or the lifecycle
// context that moves it there. The write repeats every gate so a concurrent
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
    const set = {};
    const at = new Date();
    if (change.status === 'shipped') {
        if (!settledStageStates.includes(order.payments.balance.state)) {
            throw customOrderConflict('balance_unpaid', 'Pay the balance before shipping');
        }
        set.shipment = { carrier: change.carrier, trackingNumber: change.trackingNumber, shippedAt: at, deliveredAt: null };
    }
    if (change.status === 'delivered') set['shipment.deliveredAt'] = at;
    return { set, at, match: productionGates(change.status) };
}

// change: { status, carrier, trackingNumber }; carrier and tracking only for shipped.
export async function advanceCustomOrderStatus(actor, id, change) {
    const order = await requireCustomOrder(id);
    const update = plannedUpdate(order, change);
    if (!update) return ownerCustomOrder(order);
    const saved = await mongoose.connection.transaction(async session => {
        const result = await customOrderLifecycle.transition(order, change.status, { ...update, session });
        if (result) {
            await queueNotifications(`custom_order.${change.status}`, {
                sourceId: id, user: result.user,
                data: {
                    orderRef: shortRef(id), linkId: String(id), carrier: result.shipment?.carrier, trackingNumber: result.shipment?.trackingNumber,
                    balanceDuePaise: settledStageStates.includes(result.payments.balance.state) ? 0 : result.payments.balance.amountPaise
                }
            }, session);
        }
        return result;
    });
    if (saved) {
        log('info', 'owner.custom_order_status_updated', { status: saved.status });
        await recordAudit(actor, 'custom_order.status_updated', { type: 'custom_order', id }, { status: saved.status });
        return ownerCustomOrder(saved);
    }
    const latest = await requireCustomOrder(id);
    if (!plannedUpdate(latest, change)) return ownerCustomOrder(latest);
    throw customOrderConflict('custom_order_changed', 'The custom order changed; reload it and try again');
}

export async function addCustomOrderNote(actor, id, text) {
    const note = { text, createdAt: new Date() };
    const saved = await withCustomer(CustomOrder.findOneAndUpdate(
        { _id: id, [`ownerNotes.${maxCustomOrderNotes - 1}`]: { $exists: false } },
        { $push: { ownerNotes: note } }, { returnDocument: 'after', runValidators: true }), true);
    if (!saved) {
        await requireCustomOrder(id);
        throw customOrderConflict('too_many_notes', `A custom order holds at most ${maxCustomOrderNotes} notes`);
    }
    log('debug', 'owner.custom_order_note_added');
    await recordAudit(actor, 'custom_order.note_added', { type: 'custom_order', id });
    return ownerCustomOrder(saved);
}

const paidPaise = order => ['advance', 'balance']
    .filter(stage => order.payments[stage].state === 'paid')
    .reduce((sum, stage) => sum + order.payments[stage].amountPaise, 0);
const inFlight = ['creating', 'processing'];

// Cancels an order that has not shipped. A stage mid-authorization must settle
// first, so a payment cannot land on a canceled order unnoticed. Paid stages
// become refundDuePaise; the refund itself is recorded through the refunds API.
export async function cancelCustomOrder(actor, id, { reason, canceledBy = 'owner' }) {
    for (let attempt = 0; attempt < 4; attempt++) {
        const order = await requireCustomOrder(id);
        if (order.status === 'canceled') return ownerCustomOrder(order);
        if (!cancelableCustomOrderStatuses.includes(order.status)) {
            throw customOrderConflict('order_not_cancelable', 'Shipped or delivered orders cannot be canceled');
        }
        if (['advance', 'balance'].some(stage => inFlight.includes(order.payments[stage].state))) {
            throw customOrderConflict('payment_in_progress', 'A payment is in progress; try again once it settles');
        }
        const at = new Date();
        const saved = await mongoose.connection.transaction(async session => {
            const result = await customOrderLifecycle.transition(order, 'canceled', {
                at, session,
                match: {
                    updatedAt: order.updatedAt,
                    'payments.advance.state': order.payments.advance.state, 'payments.balance.state': order.payments.balance.state
                },
                set: { cancellation: { reason, canceledBy, canceledAt: at, refundDuePaise: paidPaise(order) } }
            });
            if (result) {
                await queueNotifications('custom_order.canceled', {
                    sourceId: id, user: result.user, data: { orderRef: shortRef(id), linkId: String(id), refundDuePaise: result.cancellation.refundDuePaise }
                }, session);
            }
            return result;
        });
        if (saved) {
            log('info', 'custom_order.canceled', { canceledBy, refundDue: saved.cancellation.refundDuePaise > 0 });
            if (canceledBy === 'owner') {
                await recordAudit(actor, 'custom_order.canceled', { type: 'custom_order', id },
                    { refundDuePaise: saved.cancellation.refundDuePaise });
            }
            return ownerCustomOrder(saved);
        }
    }
    throw customOrderConflict('custom_order_changed', 'The custom order changed; reload it and try again');
}

// A customer's custom orders, newest first, one cursor page at a time.
export async function listCustomOrdersForCustomer(userId, { cursor, limit }) {
    const filter = { user: userId };
    if (cursor !== undefined) filter.$or = cursorFilter(cursor);
    const rows = await CustomOrder.find(filter).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return { customOrders: page.map(customerCustomOrder), nextCursor };
}

// The customer's own custom order (stored form), or 404 for anyone else's.
export async function customOrderForCustomer(userId, id) {
    const order = await CustomOrder.findOne({ _id: id, user: userId }).lean();
    if (!order) throw new ApiError(404, 'Custom order not found');
    return order;
}
