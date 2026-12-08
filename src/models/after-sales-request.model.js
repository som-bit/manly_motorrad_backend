import mongoose, { Schema } from 'mongoose';

// cancellation: before shipping, refunds the whole order. return / exchange:
// within the store's return window after delivery. warranty: within the
// product's warranty after delivery.
export const afterSalesKinds = ['cancellation', 'return', 'exchange', 'warranty'];
export const afterSalesReasons = ['changed_mind', 'ordered_by_mistake', 'damaged', 'defective', 'wrong_item', 'not_as_described', 'fitment_issue', 'other'];
export const afterSalesStatuses = ['requested', 'approved', 'rejected', 'received', 'completed', 'withdrawn'];
export const openAfterSalesStatuses = ['requested', 'approved', 'received'];
export const maxAfterSalesPhotos = 5;

const itemSchema = new Schema({
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    slug: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger }
}, { _id: false });

const historySchema = new Schema({
    status: { type: String, enum: afterSalesStatuses, required: true },
    at: { type: Date, required: true }
}, { _id: false });

const afterSalesRequestSchema = new Schema({
    kind: { type: String, enum: afterSalesKinds, required: true, immutable: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, immutable: true },
    items: { type: [itemSchema], required: true, immutable: true },
    reason: { type: String, enum: afterSalesReasons, required: true, immutable: true },
    details: { type: String, trim: true, maxlength: 2000, default: null, immutable: true },
    photoIds: { type: [Schema.Types.ObjectId], default: [], immutable: true },
    status: { type: String, enum: afterSalesStatuses, required: true, default: 'requested' },
    // Counts status changes; each one is a compare-and-set on it. Requests stored
    // before it existed have none and are matched as null.
    revision: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    // true while the request is open; one open request per order.
    open: { type: Boolean, default: true },
    statusHistory: { type: [historySchema], default: [] },
    resolutionNote: { type: String, trim: true, maxlength: 1000, default: null },
    restocked: { type: Boolean, default: false }
}, { timestamps: true, versionKey: false });

afterSalesRequestSchema.index({ order: 1 }, { unique: true, partialFilterExpression: { open: true } });
afterSalesRequestSchema.index({ order: 1, createdAt: -1 });
afterSalesRequestSchema.index({ user: 1, createdAt: -1, _id: -1 });
afterSalesRequestSchema.index({ createdAt: -1, _id: -1 });
afterSalesRequestSchema.index({ status: 1, createdAt: -1, _id: -1 });
afterSalesRequestSchema.index({ kind: 1, status: 1, createdAt: -1, _id: -1 });

export const AfterSalesRequest = mongoose.model('AfterSalesRequest', afterSalesRequestSchema);
