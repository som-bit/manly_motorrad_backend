import mongoose, { Schema } from 'mongoose';

// A refund paid outside the API (for example from the Razorpay dashboard) and
// recorded here. pending: promised; processed: money sent; failed: did not go
// through, so its amount no longer counts against the paid total.
export const refundStatuses = ['pending', 'processed', 'failed'];
export const refundMethods = ['razorpay', 'bank_transfer', 'other'];

const refundSchema = new Schema({
    sourceType: { type: String, enum: ['order', 'custom_order'], required: true, immutable: true },
    source: { type: Schema.Types.ObjectId, required: true, immutable: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    request: { type: Schema.Types.ObjectId, ref: 'AfterSalesRequest', default: null, immutable: true },
    amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger, immutable: true },
    method: { type: String, enum: refundMethods, required: true, immutable: true },
    status: { type: String, enum: refundStatuses, required: true },
    // Counts changes; each one is a compare-and-set on it. Refunds stored before
    // it existed have none and are matched as null.
    revision: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    reference: { type: String, trim: true, maxlength: 100, default: null },
    note: { type: String, trim: true, maxlength: 1000, default: null },
    processedAt: { type: Date, default: null }
}, { timestamps: true, versionKey: false });

refundSchema.index({ sourceType: 1, source: 1, createdAt: -1 });
// Not partial: an equality match never satisfies a $type filter, so the planner
// skipped the old partial { request: 1 } index and scanned every refund.
refundSchema.index({ request: 1, createdAt: 1, _id: 1 });
refundSchema.index({ user: 1, createdAt: -1, _id: -1 });
refundSchema.index({ createdAt: -1, _id: -1 });
refundSchema.index({ status: 1, createdAt: -1, _id: -1 });
refundSchema.index({ status: 1, processedAt: 1 });

export const Refund = mongoose.model('Refund', refundSchema);
