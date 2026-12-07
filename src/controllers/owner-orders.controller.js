import { Order, checkoutOrderFilter, fulfillmentStatuses, paymentStatuses } from '../models/orders.model.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { log } from '../utils/logger.js';
import {
    fulfillmentSummary, ownerOrderDetail, ownerOrderDetailFields, ownerOrderFields, summarizeOwnerOrder
} from '../utils/order-projections.js';
import { body, invalid, parseTimestamp, text } from '../utils/request-validation.js';
import { cursorFilter, cursorPage, newestFirst } from '../utils/cursor-page.js';

const orderIdPattern = /^[a-f0-9]{24}$/i;
const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));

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
    if (cursor !== undefined) filter.$or = cursorFilter(cursor, 'Invalid order cursor');
    const rows = await Order.find(filter).select(ownerOrderFields).sort(newestFirst).limit(Number(limit) + 1).lean();
    const { page, nextCursor } = cursorPage(rows, Number(limit));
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
    if (await Order.exists({ ...filter, canceledAfterPaymentAt: { $type: 'date' } })) {
        throw fulfillmentConflict('order', 'order_canceled', 'This order was canceled after payment');
    }
    const current = fulfillmentSummary(order, true);
    if (matchesChanges(current, changes)) return respond(res, { order: ownerOrderDetail(order) });
    if ((expected?.toISOString() ?? null) !== current.updatedAt) throw changed();
    const step = fulfillmentStatuses.indexOf(changes.status) - fulfillmentStatuses.indexOf(current.status);
    if (step < 0 || step > 1) {
        throw fulfillmentConflict('status', 'invalid_fulfillment_transition', 'Fulfillment can advance only one step');
    }

    const updatedAt = new Date(Math.max(Date.now(), (expected?.getTime() ?? -1) + 1));
    const saved = await Order.findOneAndUpdate({
        ...filter, status: 'paid', canceledAfterPaymentAt: null,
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
