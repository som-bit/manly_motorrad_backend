import mongoose from 'mongoose';
import { CustomOrder } from '../../models/custom-order.model.js';
import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { Refund } from '../../models/refund.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { log } from '../../utils/logger.js';
import { recordAudit } from '../owner/audit.service.js';
import { refundLifecycle } from '../after-sales/refund.state.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';

export { refundMethods, refundStatuses } from '../../models/refund.model.js';

function refundConflict(code, message) {
    return new ApiError(409, message, [{ field: 'amountPaise', message, code }]);
}

const paidStagesPaise = order => ['advance', 'balance']
    .filter(stage => order.payments?.[stage]?.state === 'paid')
    .reduce((sum, stage) => sum + order.payments[stage].amountPaise, 0);

async function loadSource(sourceType, id, session) {
    if (sourceType === 'order') {
        const order = await Order.findOne({ ...checkoutOrderFilter, _id: id }).select('user status totalPaise refundedPaise').session(session).lean();
        if (!order) throw new ApiError(404, 'Order not found');
        if (order.status !== 'paid') throw refundConflict('not_refundable', 'Only paid orders can be refunded');
        return { model: Order, filter: { ...checkoutOrderFilter, _id: id }, user: order.user, paidPaise: order.totalPaise };
    }
    const order = await CustomOrder.findById(id).select('user payments refundedPaise').session(session).lean();
    if (!order) throw new ApiError(404, 'Custom order not found');
    const paidPaise = paidStagesPaise(order);
    if (!paidPaise) throw refundConflict('not_refundable', 'Nothing has been paid on this custom order');
    return { model: CustomOrder, filter: { _id: id }, user: order.user, paidPaise };
}

// Moves refundedPaise by delta only while it stays within 0 and the paid total.
async function adjustRefunded(source, delta, session) {
    const current = { $ifNull: ['$refundedPaise', 0] };
    const result = await source.model.updateOne(
        { ...source.filter, $expr: { $and: [{ $lte: [{ $add: [current, delta] }, source.paidPaise] }, { $gte: [{ $add: [current, delta] }, 0] }] } },
        [{ $set: { refundedPaise: { $add: [current, delta] } } }],
        { session, updatePipeline: true }
    );
    if (!result.modifiedCount) throw refundConflict('refund_exceeds_paid', 'Refunds cannot exceed the amount paid');
}

function queueRefundEvent(status, refund, session) {
    return queueNotifications(`refund.${status}`, {
        sourceId: refund._id, user: refund.user, data: { refundRef: shortRef(refund._id), amountPaise: refund.amountPaise,
            sourceType: refund.sourceType, linkId: String(refund.source) }
    }, session);
}

// Records a refund. Inside the caller's transaction when given one; the caller
// then writes the audit entry, since a transaction callback may run twice.
// fields: { sourceType, sourceId, requestId?, amountPaise, method, status, reference?, note? }
export async function recordRefund(actor, fields, session = null) {
    const run = async txn => {
        const source = await loadSource(fields.sourceType, fields.sourceId, txn);
        await adjustRefunded(source, fields.amountPaise, txn);
        const [refund] = await Refund.create([{
            sourceType: fields.sourceType, source: fields.sourceId, user: source.user, request: fields.requestId ?? null,
            amountPaise: fields.amountPaise, method: fields.method, status: fields.status,
            reference: fields.reference ?? null, note: fields.note ?? null,
            processedAt: fields.status === 'processed' ? new Date() : null
        }], { session: txn });
        if (refund.status === 'processed') await queueRefundEvent('processed', refund, txn);
        return refund.toObject();
    };
    if (session) return refundView(await run(session));
    const refund = await mongoose.connection.transaction(run);
    await recordAudit(actor, 'refund.recorded', { type: 'refund', id: refund._id },
        { sourceType: refund.sourceType, amountPaise: refund.amountPaise, status: refund.status });
    log('info', 'refund.recorded', { sourceType: refund.sourceType, status: refund.status });
    return refundView(refund);
}

// pending -> processed | failed. A failed refund gives its amount back to the
// refundable balance.
export async function updateRefund(actor, id, { status, reference, note }) {
    const refund = await mongoose.connection.transaction(async session => {
        const current = await Refund.findById(id).session(session).lean();
        if (!current) throw new ApiError(404, 'Refund not found');
        const changes = {};
        if (reference !== undefined) changes.reference = reference;
        if (note !== undefined) changes.note = note;
        const next = status ?? current.status;
        if (next !== current.status) {
            if (!refundLifecycle.canTransition(current.status, next)) {
                const message = 'Only pending refunds can change status';
                throw new ApiError(409, message, [{ field: 'status', message, code: 'refund_settled' }]);
            }
            if (status === 'processed') changes.processedAt = new Date();
            if (status === 'failed') {
                const source = current.sourceType === 'order'
                    ? { model: Order, filter: { ...checkoutOrderFilter, _id: current.source }, paidPaise: Number.MAX_SAFE_INTEGER }
                    : { model: CustomOrder, filter: { _id: current.source }, paidPaise: Number.MAX_SAFE_INTEGER };
                await adjustRefunded(source, -current.amountPaise, session);
            }
        }
        const saved = await refundLifecycle.transition(current, next, { set: changes, session });
        if (!saved) throw new ApiError(409, 'Refund changed concurrently. Retry the request');
        if (next !== current.status && ['processed', 'failed'].includes(next)) await queueRefundEvent(next, saved, session);
        return saved;
    });
    await recordAudit(actor, 'refund.updated', { type: 'refund', id }, { status: refund.status });
    return refundView(refund);
}

const iso = date => date?.toISOString() ?? null;
function refundView(refund, owner = true) {
    return {
        id: String(refund._id), sourceType: refund.sourceType, sourceId: String(refund.source),
        requestId: refund.request ? String(refund.request) : null, amountPaise: refund.amountPaise,
        method: refund.method, status: refund.status, reference: refund.reference ?? null,
        ...(owner && { note: refund.note ?? null }),
        processedAt: iso(refund.processedAt), createdAt: iso(refund.createdAt), updatedAt: iso(refund.updatedAt)
    };
}

export async function listRefunds({ status, sourceType, sourceId, userId, cursor, limit }, owner = true) {
    const filter = {};
    if (status) filter.status = status;
    if (sourceType) filter.sourceType = sourceType;
    if (sourceId) filter.source = sourceId;
    if (userId) filter.user = userId;
    if (cursor) filter.$or = cursorFilter(cursor);
    const rows = await Refund.find(filter).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return { refunds: page.map(refund => refundView(refund, owner)), nextCursor };
}

export async function refundsForRequest(requestId, owner) {
    const rows = await Refund.find({ request: requestId }).sort({ createdAt: 1, _id: 1 }).lean();
    return rows.map(refund => refundView(refund, owner));
}
