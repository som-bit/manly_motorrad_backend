import mongoose, { Schema } from 'mongoose';

export const couponKinds = ['percent', 'fixed'];
export const couponCodePattern = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;
const nullableInteger = value => value === null || Number.isSafeInteger(value);

// percent: value is 1-100 and maxDiscountPaise may cap it. fixed: value is paise.
// The discount applies to eligible lines only: every line when both eligibility
// lists are empty. usedCount counts active and paid orders; canceled orders
// give their use back.
const couponSchema = new Schema({
    code: { type: String, required: true, match: couponCodePattern, unique: true, immutable: true },
    description: { type: String, trim: true, maxlength: 200, default: null },
    kind: { type: String, enum: couponKinds, required: true, immutable: true },
    value: { type: Number, required: true, min: 1, validate: Number.isSafeInteger, immutable: true },
    maxDiscountPaise: { type: Number, min: 1, validate: nullableInteger, default: null },
    minSubtotalPaise: { type: Number, min: 0, validate: Number.isSafeInteger, default: 0 },
    startsAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    usageLimit: { type: Number, min: 1, validate: nullableInteger, default: null },
    perCustomerLimit: { type: Number, min: 1, validate: nullableInteger, default: 1 },
    usedCount: { type: Number, min: 0, validate: Number.isSafeInteger, default: 0 },
    eligibleProducts: { type: [{ type: Schema.Types.ObjectId, ref: 'Product' }], default: [] },
    eligibleCategories: { type: [{ type: Schema.Types.ObjectId, ref: 'Categories' }], default: [] },
    active: { type: Boolean, default: true },
    // Listed on the storefront's offers page; private codes are shared by hand.
    public: { type: Boolean, default: false }
}, { timestamps: true });

couponSchema.index({ active: 1, public: 1, expiresAt: 1 });
couponSchema.index({ createdAt: -1, _id: -1 });

export const Coupon = mongoose.model('Coupon', couponSchema);
