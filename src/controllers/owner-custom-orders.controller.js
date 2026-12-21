import {
    addCustomOrderNote, advanceCustomOrderStatus, cancelCustomOrder, customOrderStatuses, getCustomOrderForOwner,
    listCustomOrdersForOwner, productionStatuses
} from '../services/custom-orders/custom-order.service.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { pageLimit } from '../utils/cursor-page.js';
import { body, invalid, queryKeys, text } from '../utils/request-validation.js';

const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));

function customOrderId(req) {
    if (!/^[a-f0-9]{24}$/i.test(req.params.customOrderId)) invalid('customOrderId', 'Must be a custom order ID');
    return req.params.customOrderId;
}

export const listOwnerCustomOrders = asyncHandler(async (req, res) => {
    const { status, balanceDue, reconciliationRequired, cursor, q } = queryKeys(req.query, ['status', 'balanceDue', 'reconciliationRequired', 'q', 'cursor', 'limit']);
    if (status !== undefined && !customOrderStatuses.includes(status)) invalid('status', 'Invalid custom order status');
    if (balanceDue !== undefined && !['true', 'false'].includes(balanceDue)) invalid('balanceDue', 'Must be true or false');
    if (reconciliationRequired !== undefined && !['true', 'false'].includes(reconciliationRequired)) {
        invalid('reconciliationRequired', 'Must be true or false');
    }
    const limit = pageLimit(req.query.limit, 100, 30);
    return respond(res, await listCustomOrdersForOwner({
        status, balanceDue: balanceDue === undefined ? undefined : balanceDue === 'true',
        reconciliationRequired: reconciliationRequired === undefined ? undefined : reconciliationRequired === 'true',
        q: q === undefined ? undefined : text(q, 'q', 100), cursor, limit
    }));
});

export const getOwnerCustomOrder = asyncHandler(async (req, res) =>
    respond(res, { customOrder: await getCustomOrderForOwner(customOrderId(req)) }));

function statusInput(req) {
    const input = body(req, ['status', 'carrier', 'trackingNumber'], ['status']);
    if (!productionStatuses.includes(input.status)) {
        invalid('status', `Must be one of ${productionStatuses.join(', ')}`);
    }
    const change = { status: input.status };
    for (const [field, max] of [['carrier', 80], ['trackingNumber', 100]]) {
        if (input.status === 'shipped') change[field] = text(input[field], field, max);
        else if (Object.hasOwn(input, field)) invalid(field, 'Only sent with status shipped');
    }
    return change;
}

export const updateOwnerCustomOrderStatus = asyncHandler(async (req, res) => {
    const id = customOrderId(req);
    const change = statusInput(req);
    return respond(res, { customOrder: await advanceCustomOrderStatus(req.user, id, change) });
});

export const addOwnerCustomOrderNote = asyncHandler(async (req, res) => {
    const id = customOrderId(req);
    const note = text(body(req, ['text'], ['text']).text, 'text', 2000);
    return respond(res, { customOrder: await addCustomOrderNote(req.user, id, note) });
});

export const cancelOwnerCustomOrder = asyncHandler(async (req, res) => {
    const id = customOrderId(req);
    const reason = text(body(req, ['reason'], ['reason']).reason, 'reason', 500);
    return respond(res, { customOrder: await cancelCustomOrder(req.user, id, { reason }) });
});
