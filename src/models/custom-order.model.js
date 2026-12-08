import mongoose, { Schema } from 'mongoose';

// awaiting_advance → accepted on the advance; production statuses follow.
// The balance must be paid before the order ships.
export const customOrderStatuses = [
    'awaiting_advance', 'accepted', 'in_production', 'quality_check', 'ready_for_dispatch', 'shipped', 'delivered', 'canceled'
];
// Statuses the owner sets, in order, one step at a time after accepted.
export const productionStatuses = ['in_production', 'quality_check', 'ready_for_dispatch', 'shipped', 'delivered'];
export const paymentStages = ['advance', 'balance'];
// unpaid: no provider order yet; creating: a provider order is being created;
// awaiting_payment: linked to a provider order; processing: authorized, not
// yet captured; paid: captured. not_required: a zero balance.
const stageStates = ['not_required', 'unpaid', 'creating', 'awaiting_payment', 'processing', 'paid'];
// A stage in one of these states needs no further payment.
export const settledStageStates = ['paid', 'not_required'];

const paise = { type: Number, required: true, min: 0, validate: Number.isSafeInteger, immutable: true };

const stageSchema = new Schema({
    amountPaise: paise,
    state: { type: String, enum: stageStates, required: true },
    keyId: { type: String, default: null },
    razorpayOrderId: { type: String, default: null },
    razorpayPaymentId: { type: String, default: null },
    creationStartedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null }
}, { _id: false });

const shipmentSchema = new Schema({
    carrier: { type: String, trim: true, maxlength: 80, default: null },
    trackingNumber: { type: String, trim: true, maxlength: 100, default: null },
    shippedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null }
}, { _id: false });

export const maxCustomOrderNotes = 200;
// Statuses from which the owner may still cancel: nothing has shipped.
export const cancelableCustomOrderStatuses = ['awaiting_advance', 'accepted', 'in_production', 'quality_check', 'ready_for_dispatch'];

const historySchema = new Schema({
    status: { type: String, enum: customOrderStatuses, required: true },
    at: { type: Date, required: true }
}, { _id: false });

const noteSchema = new Schema({
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    createdAt: { type: Date, required: true }
});

const cancellationSchema = new Schema({
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    canceledBy: { type: String, enum: ['owner', 'customer'], required: true },
    canceledAt: { type: Date, required: true },
    // What was paid when the order was canceled and must be returned.
    refundDuePaise: { type: Number, required: true, min: 0, validate: Number.isSafeInteger }
}, { _id: false });

const customOrderSchema = new Schema({
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    // One order per enquiry: accepting is idempotent through this index.
    enquiry: { type: Schema.Types.ObjectId, ref: 'Enquiry', required: true, immutable: true, unique: true },
    quote: { type: Schema.Types.ObjectId, required: true, immutable: true },
    bike: {
        modelName: { type: String, required: true, immutable: true },
        year: { type: Number, required: true, immutable: true }
    },
    part: { type: String, required: true, immutable: true },
    finish: { type: String, required: true, immutable: true },
    finishNote: { type: String, default: null, immutable: true },
    specs: { type: String, required: true, immutable: true },
    currency: { type: String, enum: ['INR'], default: 'INR', immutable: true },
    pricePaise: paise,
    leadTime: {
        minDays: { type: Number, required: true, immutable: true },
        maxDays: { type: Number, required: true, immutable: true }
    },
    paymentTerms: { type: String, default: null, immutable: true },
    deliveryAddress: { type: Schema.Types.Mixed, required: true, immutable: true },
    status: { type: String, enum: customOrderStatuses, required: true, default: 'awaiting_advance' },
    // Counts status changes; each one is a compare-and-set on it. Orders stored
    // before it existed have none and are matched as null.
    revision: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    payments: {
        advance: { type: stageSchema, required: true },
        balance: { type: stageSchema, required: true }
    },
    shipment: { type: shipmentSchema, default: null },
    // Every status the order reached, oldest first. Orders created before the
    // history existed start with an empty list.
    statusHistory: { type: [historySchema], default: [] },
    ownerNotes: {
        type: [noteSchema], default: [],
        validate: { validator: notes => notes.length <= maxCustomOrderNotes, message: 'Too many notes' }
    },
    cancellation: { type: cancellationSchema, default: null },
    // Sum of pending and processed refunds; never exceeds the paid stages.
    refundedPaise: { type: Number, min: 0, validate: Number.isSafeInteger, default: 0 },
    // Set when a payment arrives that cannot be applied automatically.
    reconciliationRequiredAt: { type: Date, default: null }
}, { timestamps: true });

customOrderSchema.index({ user: 1, createdAt: -1, _id: -1 });
customOrderSchema.index({ status: 1, createdAt: -1, _id: -1 });
customOrderSchema.index({ createdAt: -1, _id: -1 });
customOrderSchema.index({ 'payments.balance.state': 1, createdAt: -1, _id: -1 });
customOrderSchema.index({ 'payments.advance.razorpayOrderId': 1 }, { partialFilterExpression: { 'payments.advance.razorpayOrderId': { $type: 'string' } } });
customOrderSchema.index({ 'payments.balance.razorpayOrderId': 1 }, { partialFilterExpression: { 'payments.balance.razorpayOrderId': { $type: 'string' } } });

export const CustomOrder = mongoose.model('CustomOrder', customOrderSchema);
