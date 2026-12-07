import { Order, checkoutOrderFilter, fulfillmentStatuses, paymentStatuses } from '../models/orders.model.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { log } from '../utils/logger.js';
import {
    fulfillmentSummary, ownerOrderDetail, ownerOrderDetailFields, ownerOrderFields, summarizeOwnerOrder
} from '../utils/order-projections.js';
import { body, invalid, text } from '../utils/request-validation.js';

const orderIdPattern = /^[a-f0-9]{24}$/i;
const newestFirst = { createdAt: -1, _id: -1 };
const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));

function parseTimestamp(value) {
    const match = typeof value === 'string' &&
        /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
    if (!match) return null;
    const [, clock, fraction = '', zone] = match;
    const local = clock + '.' + fraction.padEnd(3, '0');
    const calendar = new Date(local + 'Z');
    if (!Number.isFinite(calendar.getTime()) || calendar.toISOString() !== local + 'Z') return null;
    return zone === 'Z' ? calendar : new Date(local + zone);
}

function cursorFilter(cursor) {
    if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(cursor)) invalid('cursor', 'Invalid order cursor');
    const decoded = Buffer.from(cursor, 'base64url');
    let value;
    try {
        value = JSON.parse(decoded.toString('utf8'));
    } catch {
        invalid('cursor', 'Invalid order cursor');
    }
    if (decoded.toString('base64url') !== cursor || !Array.isArray(value) || value.length !== 2 ||
        typeof value[1] !== 'string' || !orderIdPattern.test(value[1])) invalid('cursor', 'Invalid order cursor');
    const createdAt = parseTimestamp(value[0]);
    if (!createdAt) invalid('cursor', 'Invalid order cursor');
    return [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: value[1] } }];
}

export const listOwnerOrders = asyncHandler(async (req, res) => {
    const { status, paymentStatus, fulfillmentStatus, cursor, limit = '30' } = req.query;
    const filter = { ...checkoutOrderFilter };
    if (status !== undefined && !paymentStatuses.includes(status)) invalid('status', 'Invalid payment status');
    if (paymentStatus !== undefined && (!paymentStatuses.includes(paymentStatus) ||
        (status !== undefined && status !== paymentStatus))) invalid('paymentStatus', 'Invalid payment status');
    if (status !== undefined || paymentStatus !== undefined) filter.status = paymentStatus ?? status;
    if (fulfillmentStatus !== undefined) {
        if (!fulfillmentStatuses.includes(fulfillmentStatus)) invalid('fulfillmentStatus', 'Invalid fulfillment status');
        filter['fulfillment.status'] = fulfillmentStatus === 'unfulfilled'
            ? { $in: ['unfulfilled', null] } : fulfillmentStatus;
    }
    if (typeof limit !== 'string' || !/^[1-9][0-9]*$/.test(limit) || Number(limit) > 100) {
        invalid('limit', 'Must be a whole number from 1 to 100');
    }
    if (cursor !== undefined) filter.$or = cursorFilter(cursor);
    const rows = await Order.find(filter).select(ownerOrderFields).sort(newestFirst).limit(Number(limit) + 1).lean();
    const page = rows.slice(0, Number(limit));
    const last = page.at(-1);
    const nextCursor = rows.length > page.length
        ? Buffer.from(JSON.stringify([last.createdAt.toISOString(), String(last._id)])).toString('base64url') : null;
    return respond(res, { orders: page.map(summarizeOwnerOrder), nextCursor });
});

function orderFilter(orderId) {
    if (!orderIdPattern.test(orderId)) invalid('orderId', 'Must be an order ID');
    return { ...checkoutOrderFilter, _id: orderId };
}

async function requireOrder(filter) {
    const order = await Order.findOne(filter).select(ownerOrderDetailFields).lean();
    if (!order) throw new ApiError(404, 'Order not found');
    return order;
}

export const getOwnerOrder = asyncHandler(async (req, res) =>
    respond(res, { order: ownerOrderDetail(await requireOrder(orderFilter(req.params.orderId))) }));

function fulfillmentInput(req) {
    const input = body(req, ['status', 'expectedUpdatedAt', 'carrier', 'trackingNumber']);
    if (!fulfillmentStatuses.includes(input.status)) invalid('status', 'Invalid fulfillment status');
    const expected = input.expectedUpdatedAt === null ? null : parseTimestamp(input.expectedUpdatedAt);
    if (!expected && input.expectedUpdatedAt !== null) invalid('expectedUpdatedAt', 'Must be an ISO timestamp or null');
    const changes = { status: input.status };
    for (const [field, limit] of [['carrier', 80], ['trackingNumber', 100]]) {
        if (Object.hasOwn(input, field)) changes[field] = input[field] === null ? null : text(input[field], field, limit);
    }
    return { expected, changes };
}

function fulfillmentConflict(field, code, message) {
    log('debug', 'owner.fulfillment_conflict', { code });
    return new ApiError(409, message, [{ field, message, code }]);
}

const notPaid = () => fulfillmentConflict('order', 'order_not_paid', 'Only paid orders can be fulfilled');
const changed = () => fulfillmentConflict('expectedUpdatedAt', 'fulfillment_changed', 'Order fulfillment changed');
const matchesChanges = (current, changes) => Object.entries(changes).every(([field, value]) => current[field] === value);

export const updateOwnerFulfillment = asyncHandler(async (req, res) => {
    const filter = orderFilter(req.params.orderId);
    const { expected, changes } = fulfillmentInput(req);
    const order = await requireOrder(filter);
    if (order.status !== 'paid') throw notPaid();
    const current = fulfillmentSummary(order, true);
    if (matchesChanges(current, changes)) return respond(res, { order: ownerOrderDetail(order) });
    if ((expected?.toISOString() ?? null) !== current.updatedAt) throw changed();
    const step = fulfillmentStatuses.indexOf(changes.status) - fulfillmentStatuses.indexOf(current.status);
    if (step < 0 || step > 1) {
        throw fulfillmentConflict('status', 'invalid_fulfillment_transition', 'Fulfillment can advance only one step');
    }

    const updatedAt = new Date(Math.max(Date.now(), (expected?.getTime() ?? -1) + 1));
    const saved = await Order.findOneAndUpdate({
        ...filter, status: 'paid',
        'fulfillment.status': order.fulfillment?.status ?? null,
        'fulfillment.carrier': order.fulfillment?.carrier ?? null,
        'fulfillment.trackingNumber': order.fulfillment?.trackingNumber ?? null,
        'fulfillment.updatedAt': expected
    }, { $set: { fulfillment: { ...current, ...changes, updatedAt } } }, { new: true, runValidators: true })
        .select(ownerOrderDetailFields).lean();
    if (saved) {
        log('debug', 'owner.fulfillment_updated', { status: changes.status });
        return respond(res, { order: ownerOrderDetail(saved) });
    }
    const latest = await requireOrder(filter);
    if (latest.status !== 'paid') throw notPaid();
    if (matchesChanges(fulfillmentSummary(latest, true), changes)) return respond(res, { order: ownerOrderDetail(latest) });
    throw changed();
});
