import { AfterSalesRequest, openAfterSalesStatuses } from '../../models/after-sales-request.model.js';
import { defineLifecycle } from '../lifecycle.js';

// After-sales request. A request is decided once: rejected, approved (returns,
// exchanges, warranty) or, for a cancellation, completed at once with the
// order voided and the refund recorded. Approved goods are received, then the
// request is completed. Only a requested one can be withdrawn. Callers name
// the source they require (ctx.from), so a stale read is refused, not retried.
// Every change is a compare-and-set on revision (legacy requests match null)
// and appends to statusHistory; `open` follows the status.
export const afterSalesLifecycle = defineLifecycle({
    name: 'after_sales',
    model: AfterSalesRequest,
    transitions: {
        requested: ['approved', 'rejected', 'withdrawn', 'completed'],
        approved: ['received'],
        received: ['completed'],
        rejected: [],
        completed: [],
        withdrawn: []
    },
    guards: {
        approved: request => request.kind !== 'cancellation',
        received: request => request.kind !== 'cancellation',
        completed: (request, { from }) => !from?.includes('requested') || request.kind === 'cancellation'
    },
    match: request => ({ revision: request.revision ?? null }),
    update: (request, status, { set = {}, at = new Date() }) => ({
        $set: { status, open: openAfterSalesStatuses.includes(status), ...set },
        $push: { statusHistory: { status, at } },
        $inc: { revision: 1 }
    }),
    writeOptions: { runValidators: true }
});
