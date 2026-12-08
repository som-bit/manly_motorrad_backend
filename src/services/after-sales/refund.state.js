import { Refund } from '../../models/refund.model.js';
import { defineLifecycle } from '../lifecycle.js';

// A recorded refund: pending -> processed | failed, once. A same-status
// change edits only the reference or note, which stays allowed on settled
// refunds. Every write is a compare-and-set on status and revision (legacy
// refunds match null); ctx.set holds the fields that travel with it.
export const refundLifecycle = defineLifecycle({
    name: 'refund',
    model: Refund,
    transitions: {
        pending: ['pending', 'processed', 'failed'],
        processed: ['processed'],
        failed: ['failed']
    },
    match: refund => ({ revision: refund.revision ?? null }),
    update: (refund, status, { set = {} }) => ({ $set: { status, ...set }, $inc: { revision: 1 } }),
    writeOptions: { runValidators: true }
});
