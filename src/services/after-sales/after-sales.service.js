import mongoose from 'mongoose';
import { AfterSalesPhoto } from '../../models/after-sales-photo.model.js';
import { AfterSalesRequest, openAfterSalesStatuses } from '../../models/after-sales-request.model.js';
import { CustomOrder } from '../../models/custom-order.model.js';
import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { log } from '../../utils/logger.js';
import { shelfStockUpdate } from '../checkout/shelf-inventory.js';
import { recordAudit } from '../owner/audit.service.js';
import { afterSalesLifecycle } from './after-sales.state.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';
import { recordStockMovements } from '../owner/inventory.service.js';
import { recordRefund, refundsForRequest } from '../payments/refund.service.js';
import { returnWindowDays } from '../owner/store-settings.service.js';

export { afterSalesKinds, afterSalesReasons, afterSalesStatuses, maxAfterSalesPhotos, returnReasons } from '../../models/after-sales-request.model.js';

const dayMs = 86_400_000;

function afterSalesConflict(code, message, field = 'request') {
    log('debug', 'after_sales.conflict', { code });
    return new ApiError(409, message, [{ field, message, code }]);
}

const deliveredAt = order => order.fulfillment?.status === 'delivered' ? order.fulfillment.updatedAt : null;

async function warrantyMonths(productIds) {
    const products = await Product.find({ _id: { $in: productIds } }).select('publicCatalog.specs.warranty.months').lean();
    return new Map(products.map(product => [String(product._id), product.publicCatalog?.specs?.warranty?.months ?? 0]));
}

// Picks the requested order lines. items: [{ slug, quantity }] or undefined for all.
function chooseItems(order, items) {
    if (!items) return order.items.map(({ product, name, slug, quantity }) => ({ product, name, slug, quantity }));
    const lines = new Map(order.items.map(item => [item.slug, item]));
    return items.map(({ slug, quantity }, index) => {
        const line = lines.get(slug);
        if (!line) throw new ApiError(400, 'Invalid request', [{ field: `items.${index}.slug`, message: 'Not an item of this order' }]);
        if (quantity > line.quantity) throw new ApiError(400, 'Invalid request', [{ field: `items.${index}.quantity`, message: 'More than was ordered' }]);
        return { product: line.product, name: line.name, slug, quantity };
    });
}

async function checkEligibility(kind, order, items, now) {
    if (order.status !== 'paid') throw afterSalesConflict('order_not_paid', 'Only paid orders have after-sales support');
    if (order.canceledAfterPaymentAt) throw afterSalesConflict('order_canceled', 'This order has been canceled');
    const fulfillment = order.fulfillment?.status ?? 'unfulfilled';
    if (kind === 'cancellation') {
        if (!['unfulfilled', 'packed'].includes(fulfillment)) {
            throw afterSalesConflict('order_shipped', 'Shipped orders cannot be canceled; request a return after delivery');
        }
        return;
    }
    const delivered = deliveredAt(order);
    if (!delivered) throw afterSalesConflict('order_not_delivered', 'Returns, exchanges and warranty claims open after delivery');
    if (kind === 'warranty') {
        const months = await warrantyMonths(items.map(item => item.product));
        for (const item of items) {
            const covered = months.get(String(item.product)) ?? 0;
            const ends = new Date(delivered);
            ends.setUTCMonth(ends.getUTCMonth() + covered);
            if (!covered || ends <= now) throw afterSalesConflict('warranty_not_covered', `${item.name} is not under warranty`, 'items');
        }
        return;
    }
    const days = await returnWindowDays();
    if (now.getTime() - delivered.getTime() > days * dayMs) {
        throw afterSalesConflict('return_window_closed', `Returns and exchanges close ${days} days after delivery`);
    }
}

async function storeRequest(userId, order, items, fields, extra = {}) {
    const now = new Date();
    await AfterSalesRequest.init();
    const _id = new mongoose.Types.ObjectId();
    const photos = fields.photos.map(photo => ({ _id: new mongoose.Types.ObjectId(), request: _id, user: userId, ...photo }));
    if (photos.length) await AfterSalesPhoto.insertMany(photos);
    try {
        const request = await mongoose.connection.transaction(async session => {
            const [created] = await AfterSalesRequest.create([{
                _id, kind: fields.kind, user: userId, order: order._id, items, reason: fields.reason, details: fields.details ?? null,
                photoIds: photos.map(photo => photo._id), statusHistory: [{ status: 'requested', at: now }], ...extra
            }], { session });
            await queueRequestEvent('after_sales.requested', created, session);
            return created;
        });
        log('info', 'after_sales.requested', { kind: fields.kind, photoCount: photos.length });
        return requestView(request.toObject(), [], false);
    } catch (error) {
        if (photos.length) await AfterSalesPhoto.deleteMany({ request: _id }).catch(() => log('warn', 'after_sales.photo_cleanup_failed'));
        if (error.code === 11000) throw afterSalesConflict('request_open', 'This order already has an open request');
        throw error;
    }
}

const orderFields = 'status items fulfillment canceledAfterPaymentAt';

// fields: { kind, reason, details, items?, photos: [{ bytes, mime }] }
export async function createAfterSalesRequest(userId, orderId, fields) {
    const order = await Order.findOne({ ...checkoutOrderFilter, _id: orderId, user: userId }).select(orderFields).lean();
    if (!order) throw new ApiError(404, 'Order not found');
    const items = chooseItems(order, fields.kind === 'cancellation' ? undefined : fields.items);
    await checkEligibility(fields.kind, order, items, new Date());
    if (fields.kind === 'warranty' && !fields.photos.length) {
        throw new ApiError(400, 'Invalid request', [{ field: 'photos', message: 'Attach at least one photo of the problem' }]);
    }
    return storeRequest(userId, order, items, fields);
}

// Custom (made-to-order) orders are never returnable; they are a separate collection.
async function requireNormalOrder(userId, orderId) {
    const order = await Order.findOne({ ...checkoutOrderFilter, _id: orderId, user: userId }).select(orderFields).lean();
    if (order) return order;
    if (await CustomOrder.exists({ _id: orderId, user: userId })) {
        throw afterSalesConflict('custom_order_not_returnable', 'Custom and made-to-order items cannot be returned');
    }
    throw new ApiError(404, 'Order not found');
}

// Units of each line already claimed by a return that is open or completed.
async function returnedQuantities(orderId) {
    const requests = await AfterSalesRequest.find({ order: orderId, kind: 'return', status: { $in: [...openAfterSalesStatuses, 'completed'] } })
        .select('items').lean();
    const claimed = new Map();
    for (const { items } of requests) for (const item of items) claimed.set(item.slug, (claimed.get(item.slug) ?? 0) + item.quantity);
    return claimed;
}

async function returnProblem(order, now) {
    try {
        await checkEligibility('return', order, [], now);
        return null;
    } catch (error) {
        if (error instanceof ApiError && error.statusCode === 409) return { code: error.errors[0].code, message: error.message };
        throw error;
    }
}

export async function returnEligibility(userId, orderId) {
    const now = new Date();
    let order;
    try {
        order = await requireNormalOrder(userId, orderId);
    } catch (error) {
        if (error.errors?.[0]?.code !== 'custom_order_not_returnable') throw error;
        return { orderId: String(orderId), eligible: false, code: 'custom_order_not_returnable', message: error.message, deliveredAt: null, windowEndsAt: null, items: [], returnShippingPaidBy: 'shop' };
    }
    const problem = await returnProblem(order, now);
    const claimed = await returnedQuantities(order._id);
    const delivered = deliveredAt(order);
    const days = await returnWindowDays();
    const items = order.items.map(({ name, slug, quantity }) => ({ name, slug, orderedQuantity: quantity, returnableQuantity: Math.max(0, quantity - (claimed.get(slug) ?? 0)) }));
    const open = await AfterSalesRequest.exists({ order: order._id, open: true });
    const blocked = problem ?? (open ? { code: 'request_open', message: 'This order already has an open request' } : null)
        ?? (items.some(item => item.returnableQuantity > 0) ? null : { code: 'nothing_returnable', message: 'Every item of this order has already been returned' });
    return {
        orderId: String(order._id), eligible: !blocked, code: blocked?.code ?? null, message: blocked?.message ?? null,
        deliveredAt: iso(delivered), windowEndsAt: delivered ? iso(new Date(delivered.getTime() + days * dayMs)) : null,
        items, returnShippingPaidBy: 'shop'
    };
}

// fields: { reason, details, items, photos: [{ bytes, mime }] }; the controller has checked the acknowledgement.
export async function createReturnRequest(userId, orderId, fields) {
    const order = await requireNormalOrder(userId, orderId);
    const items = chooseItems(order, fields.items);
    await checkEligibility('return', order, items, new Date());
    const claimed = await returnedQuantities(order._id);
    const ordered = new Map(order.items.map(item => [item.slug, item.quantity]));
    items.forEach((item, index) => {
        if (item.quantity > ordered.get(item.slug) - (claimed.get(item.slug) ?? 0)) {
            throw afterSalesConflict('already_returned', `${item.name} has already been returned or is in an open return`, `items.${index}.quantity`);
        }
    });
    return storeRequest(userId, order, items, { ...fields, kind: 'return' }, { returnShippingPaidBy: 'shop', packagingAcknowledged: true });
}

const iso = date => date?.toISOString() ?? null;
function requestView(request, refunds, owner) {
    return {
        id: String(request._id), kind: request.kind, orderId: String(request.order), status: request.status,
        reason: request.reason, details: request.details ?? null,
        items: request.items.map(({ name, slug, quantity }) => ({ name, slug, quantity })),
        photoIds: request.photoIds.map(String), resolutionNote: request.resolutionNote ?? null,
        timeline: request.statusHistory.map(entry => ({ status: entry.status, at: iso(entry.at) })),
        returnShippingPaidBy: request.returnShippingPaidBy ?? null, packagingAcknowledged: request.packagingAcknowledged ?? null,
        refunds, ...(owner && { restocked: request.restocked === true }),
        createdAt: iso(request.createdAt), updatedAt: iso(request.updatedAt)
    };
}

async function view(request, owner) {
    return requestView(request, await refundsForRequest(request._id, owner), owner);
}

export async function listAfterSalesRequests({ userId, kind, status, cursor, limit }, owner) {
    const filter = {};
    if (userId) filter.user = userId;
    if (kind) filter.kind = kind;
    if (status) filter.status = status;
    if (cursor) filter.$or = cursorFilter(cursor);
    const rows = await AfterSalesRequest.find(filter).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return { requests: page.map(request => requestView(request, undefined, owner)).map(({ refunds, ...rest }) => rest), nextCursor };
}

async function requireRequest(id, userId = null) {
    const request = await AfterSalesRequest.findOne({ _id: id, ...(userId && { user: userId }) }).lean();
    if (!request) throw new ApiError(404, 'Request not found');
    return request;
}

export async function getAfterSalesRequest(id, userId = null) {
    return view(await requireRequest(id, userId), !userId);
}

export async function afterSalesPhoto(requestId, photoId, userId = null) {
    const request = await requireRequest(requestId, userId);
    if (!request.photoIds.some(id => String(id) === photoId)) throw new ApiError(404, 'Photo not found');
    const photo = await AfterSalesPhoto.findOne({ _id: photoId, request: request._id }).lean();
    if (!photo) throw new ApiError(404, 'Photo not found');
    return { bytes: Buffer.from(photo.bytes.buffer ?? photo.bytes), mime: photo.mime };
}

// Moves a request from one of fromStatuses to status, in session when given.
async function transition(request, fromStatuses, status, extra = {}, session = null) {
    const saved = await afterSalesLifecycle.transition(request, status, { from: fromStatuses, set: extra, session });
    if (!saved) throw afterSalesConflict('invalid_transition', `A ${request.status} request cannot become ${status}`, 'status');
    return saved;
}

function queueRequestEvent(event, request, session) {
    return queueNotifications(event, {
        sourceId: request._id, user: request.user, data: { requestRef: shortRef(request._id), kind: request.kind, linkId: String(request.order) }
    }, session);
}

// transition plus the customer's email, in one transaction.
function transitionAndNotify(request, fromStatuses, status, extra) {
    return mongoose.connection.transaction(async session => {
        const saved = await transition(request, fromStatuses, status, extra, session);
        await queueRequestEvent(`after_sales.${status}`, saved, session);
        return saved;
    });
}

async function restock(request, session) {
    const movements = [];
    for (const item of request.items) {
        const result = await Product.updateOne({ _id: item.product, stock: { $gte: 0, $lte: Number.MAX_SAFE_INTEGER - item.quantity } },
            shelfStockUpdate({ $add: ['$stock', item.quantity] }), { session, updatePipeline: true });
        if (!result.matchedCount) continue;
        const after = await Product.findById(item.product).select('stock').session(session).lean();
        movements.push({ product: item.product, delta: item.quantity, stockAfter: after?.stock ?? null, reason: 'return_restock', refType: 'return', refId: String(request._id) });
    }
    await recordStockMovements(movements, session);
}

export async function customerWithdraw(userId, id) {
    const request = await requireRequest(id, userId);
    const saved = await transition(request, ['requested'], 'withdrawn');
    log('info', 'after_sales.withdrawn', { kind: saved.kind });
    return view(saved, false);
}

// Approving a cancellation voids the order, puts the stock back and records a
// pending refund of everything still refundable, all in one transaction.
async function approveCancellation(actor, request, note) {
    const saved = await mongoose.connection.transaction(async session => {
        const order = await Order.findOneAndUpdate({
            ...checkoutOrderFilter, _id: request.order, status: 'paid', canceledAfterPaymentAt: null,
            'fulfillment.status': { $nin: ['shipped', 'delivered'] }
        }, { $set: { canceledAfterPaymentAt: new Date() } }, { returnDocument: 'after', session }).select('totalPaise refundedPaise').lean();
        if (!order) throw afterSalesConflict('order_shipped', 'The order shipped or changed; it can no longer be canceled');
        await restock(request, session);
        const amountPaise = order.totalPaise - (order.refundedPaise ?? 0);
        if (amountPaise > 0) {
            await recordRefund(actor, {
                sourceType: 'order', sourceId: request.order, requestId: request._id, amountPaise, method: 'razorpay', status: 'pending'
            }, session);
        }
        const completed = await transition(request, ['requested'], 'completed', { resolutionNote: note, restocked: true }, session);
        await queueRequestEvent('after_sales.approved', completed, session);
        return completed;
    });
    return saved;
}

export async function decideRequest(actor, id, { decision, note }) {
    const request = await requireRequest(id);
    if (request.status !== 'requested') throw afterSalesConflict('invalid_transition', `A ${request.status} request cannot be decided`, 'status');
    let saved;
    if (decision === 'reject') saved = await transitionAndNotify(request, ['requested'], 'rejected', { resolutionNote: note });
    else if (request.kind === 'cancellation') saved = await approveCancellation(actor, request, note);
    else saved = await transitionAndNotify(request, ['requested'], 'approved', { resolutionNote: note });
    await recordAudit(actor, `after_sales.${decision === 'reject' ? 'rejected' : 'approved'}`, { type: 'after_sales', id }, { kind: request.kind });
    log('info', 'after_sales.decided', { kind: request.kind, decision });
    return view(saved, true);
}

// The returned goods arrived. restock puts returns and exchanges back on the shelf.
export async function receiveRequest(actor, id, { restock: putBack }) {
    const request = await requireRequest(id);
    if (request.kind === 'cancellation') throw afterSalesConflict('invalid_transition', 'Cancellations have nothing to receive', 'status');
    if (putBack && request.kind === 'warranty') throw afterSalesConflict('not_restockable', 'Warranty claims are not restocked', 'restock');
    const saved = await mongoose.connection.transaction(async session => {
        const updated = await transition(request, ['approved'], 'received', { restocked: Boolean(putBack) }, session);
        if (putBack) await restock(request, session);
        return updated;
    });
    await recordAudit(actor, 'after_sales.received', { type: 'after_sales', id }, { kind: request.kind, restocked: Boolean(putBack) });
    return view(saved, true);
}

export async function completeRequest(actor, id, { note }) {
    const request = await requireRequest(id);
    const saved = await transitionAndNotify(request, ['received'], 'completed', note === undefined ? {} : { resolutionNote: note });
    await recordAudit(actor, 'after_sales.completed', { type: 'after_sales', id }, { kind: request.kind });
    return view(saved, true);
}

// The order and request a refund may cite: the request must belong to the order.
export async function requestForRefund(requestId, orderId) {
    const request = await AfterSalesRequest.findOne({ _id: requestId, order: orderId }).select('_id').lean();
    if (!request) throw new ApiError(400, 'Invalid request', [{ field: 'requestId', message: 'Must be a request for this order' }]);
}

// A return of the customer's own, or 404 for any other kind of request.
export async function getOwnReturn(id, userId) {
    const request = await requireRequest(id, userId);
    if (request.kind !== 'return') throw new ApiError(404, 'Request not found');
    return view(request, false);
}
