import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { body, invalid, parseTimestamp, text } from '../utils/request-validation.js';
import {
    fulfillmentStatuses, listOrdersForOwner, orderForOwner, paymentStatuses, updateFulfillment
} from '../services/orders/order.service.js';

const orderIdPattern = /^[a-f0-9]{24}$/i;
const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));

export const listOwnerOrders = asyncHandler(async (req, res) => {
    const { status, paymentStatus, fulfillmentStatus, reconciliationRequired, cursor, limit = '30' } = req.query;
    if (status !== undefined && !paymentStatuses.includes(status)) invalid('status', 'Invalid payment status');
    if (paymentStatus !== undefined && (!paymentStatuses.includes(paymentStatus) ||
        (status !== undefined && status !== paymentStatus))) invalid('paymentStatus', 'Invalid payment status');
    if (fulfillmentStatus !== undefined && !fulfillmentStatuses.includes(fulfillmentStatus)) {
        invalid('fulfillmentStatus', 'Invalid fulfillment status');
    }
    if (reconciliationRequired !== undefined && !['true', 'false'].includes(reconciliationRequired)) {
        invalid('reconciliationRequired', 'Must be true or false');
    }
    if (typeof limit !== 'string' || !/^[1-9][0-9]*$/.test(limit) || Number(limit) > 100) {
        invalid('limit', 'Must be a whole number from 1 to 100');
    }
    return respond(res, await listOrdersForOwner({
        status: paymentStatus ?? status, fulfillmentStatus, cursor, limit: Number(limit),
        reconciliationRequired: reconciliationRequired === undefined ? undefined : reconciliationRequired === 'true'
    }));
});

function orderIdParam(orderId) {
    if (!orderIdPattern.test(orderId)) invalid('orderId', 'Must be an order ID');
    return orderId;
}

export const getOwnerOrder = asyncHandler(async (req, res) =>
    respond(res, { order: await orderForOwner(orderIdParam(req.params.orderId)) }));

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

export const updateOwnerFulfillment = asyncHandler(async (req, res) => {
    const orderId = orderIdParam(req.params.orderId);
    const { expected, changes } = fulfillmentInput(req);
    return respond(res, { order: await updateFulfillment(orderId, expected, changes) });
});
