import mongoose, { Schema } from 'mongoose';

// awaiting_advance → accepted on the advance; production statuses follow.
// The balance must be paid before the order ships.
export const customOrderStatuses = [
    'awaiting_advance', 'accepted', 'in_production', 'quality_check', 'ready_for_dispatch', 'shipped', 'delivered', 'canceled'
];
export const paymentStages = ['advance', 'balance'];
// unpaid: no provider order yet; creating: a provider order is being created;
// awaiting_payment: linked to a provider order; processing: authorized, not
// yet captured; paid: captured. not_required: a zero balance.
export const stageStates = ['not_required', 'unpaid', 'creating', 'awaiting_payment', 'processing', 'paid'];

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
    payments: {
        advance: { type: stageSchema, required: true },
        balance: { type: stageSchema, required: true }
    },
    // Set when a payment arrives that cannot be applied automatically.
    reconciliationRequiredAt: { type: Date, default: null }
}, { timestamps: true });

customOrderSchema.index({ user: 1, createdAt: -1, _id: -1 });
customOrderSchema.index({ status: 1, createdAt: -1, _id: -1 });
customOrderSchema.index({ createdAt: -1, _id: -1 });
customOrderSchema.index({ 'payments.advance.razorpayOrderId': 1 }, { partialFilterExpression: { 'payments.advance.razorpayOrderId': { $type: 'string' } } });
customOrderSchema.index({ 'payments.balance.razorpayOrderId': 1 }, { partialFilterExpression: { 'payments.balance.razorpayOrderId': { $type: 'string' } } });

export const CustomOrder = mongoose.model('CustomOrder', customOrderSchema);
