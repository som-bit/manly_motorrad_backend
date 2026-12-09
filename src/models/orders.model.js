import mongoose, { Schema } from "mongoose";

const checkoutVersion = 1;
function checkoutRequired() {
    return (this.ownerDocument?.() ?? this).checkoutVersion === checkoutVersion;
}
const money = { type: Number, min: 0, validate: Number.isSafeInteger, immutable: true, required: checkoutRequired };
export const paymentStatuses = ['pending_payment', 'payment_processing', 'paid', 'canceled'];
export const fulfillmentStatuses = ['unfulfilled', 'packed', 'shipped', 'delivered'];
const fulfillmentSchema = new Schema({
    status: { type: String, enum: fulfillmentStatuses },
    carrier: { type: String, trim: true, maxlength: 80 },
    trackingNumber: { type: String, trim: true, maxlength: 100 },
    updatedAt: Date
}, { _id: false });

const orderSchema = new Schema({
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    items: [
        {
            product: {
                type: Schema.Types.ObjectId,
                ref: 'Product',
                required: true,
                immutable: true
            },
            quantity: {
                type: Number,
                required: true,
                immutable: true,
                validate(value) { return !checkoutRequired.call(this) || (Number.isSafeInteger(value) && value > 0); }
            },
            price: {
                type: Number,
                required() { return this.ownerDocument().checkoutVersion !== checkoutVersion; }
            },
            name: { type: String, immutable: true, required: checkoutRequired },
            slug: { type: String, immutable: true, required: checkoutRequired },
            unitPricePaise: money
        }
    ],
    shippingAddress: {
        type: String,
        trim: true
    },
    paymentMethod: {
        type: String,
        trim: true
    },
    paymentResult: { // Add information about payment result
        id: { type: String },
        status: { type: String },
        update_time: { type: Date },
        email_address: { type: String }
    },
    totalPrice: {
        type: Number,
        required() { return this.checkoutVersion !== checkoutVersion; }
    },
    isPaid: {
        type: Boolean,
        default: false
    },
    paidAt: {
        type: Date
    },
    isDelivered: {
        type: Boolean,
        default: false
    },
    deliveredAt: {
        type: Date
    },
    trackingNumber: {
        type: String
    },
    checkoutVersion: { type: Number, immutable: true },
    // cart: the customer's cart; buy_now: one product bought directly.
    source: { type: String, enum: ['cart', 'buy_now'], immutable: true },
    attemptKey: { type: String, immutable: true, required: checkoutRequired },
    addressId: { type: String, immutable: true, required: checkoutRequired },
    deliveryAddress: { type: Schema.Types.Mixed, immutable: true, required: checkoutRequired },
    cartRevision: { type: Number, immutable: true },
    currency: { type: String, enum: ['INR'], immutable: true, required: checkoutRequired },
    subtotalPaise: money,
    shippingPaise: money,
    // Absent on orders placed before coupons existed.
    discountPaise: { type: Number, min: 0, validate: Number.isSafeInteger, immutable: true },
    coupon: {
        type: new Schema({
            code: { type: String, required: true }, kind: { type: String, required: true }, value: { type: Number, required: true }
        }, { _id: false }),
        default: undefined, immutable: true
    },
    totalPaise: money,
    status: { type: String, enum: paymentStatuses },
    fulfillment: { type: fulfillmentSchema },
    reservationState: { type: String, enum: ['reserved', 'consumed', 'released'] },
    // Set when an approved cancellation request voids a paid order before shipping.
    canceledAfterPaymentAt: { type: Date, default: undefined },
    // Sum of pending and processed refunds; never exceeds totalPaise.
    refundedPaise: { type: Number, min: 0, validate: Number.isSafeInteger, default: undefined },
    expiresAt: { type: Date, immutable: true },
    nextSweepAt: Date,
    creationState: { type: String, enum: ['not_started', 'creating', 'linked'] },
    creationStartedAt: Date,
    paymentRevision: Number,
    payment: {
        provider: { type: String, enum: ['razorpay'], immutable: true },
        keyId: { type: String, immutable: true },
        razorpayOrderId: String,
        razorpayPaymentId: String
    },
    reconciliationRequiredAt: Date
}, { timestamps: true });

const checkoutOrderFilter = { checkoutVersion };
const activeOrderFilter = { ...checkoutOrderFilter, reservationState: 'reserved' };
orderSchema.index({ user: 1, attemptKey: 1 }, { unique: true, partialFilterExpression: checkoutOrderFilter });
orderSchema.index({ user: 1, reservationState: 1 }, { unique: true, partialFilterExpression: activeOrderFilter });
orderSchema.index({ 'payment.razorpayOrderId': 1 }, {
    unique: true, partialFilterExpression: { ...checkoutOrderFilter, 'payment.razorpayOrderId': { $type: 'string' } }
});
orderSchema.index({ user: 1, createdAt: -1, _id: -1 }, { partialFilterExpression: checkoutOrderFilter });
orderSchema.index({ createdAt: -1, _id: -1 }, { partialFilterExpression: checkoutOrderFilter });
orderSchema.index({ status: 1, paidAt: 1 }, { partialFilterExpression: checkoutOrderFilter });
orderSchema.index({ status: 1, createdAt: -1, _id: -1 }, { partialFilterExpression: checkoutOrderFilter });
orderSchema.index({ 'fulfillment.status': 1, createdAt: -1, _id: -1 }, { partialFilterExpression: checkoutOrderFilter });
orderSchema.index({ status: 1, nextSweepAt: 1 }, { partialFilterExpression: activeOrderFilter });
orderSchema.index({ createdAt: -1, _id: -1 }, {
    name: 'reconciliation_required_createdAt',
    partialFilterExpression: { ...checkoutOrderFilter, reconciliationRequiredAt: { $type: 'date' } }
});
orderSchema.index({ 'coupon.code': 1, user: 1, status: 1 }, { partialFilterExpression: { ...checkoutOrderFilter, 'coupon.code': { $type: 'string' } } });

export const Order = mongoose.model("Order", orderSchema)
export { checkoutOrderFilter, activeOrderFilter };
