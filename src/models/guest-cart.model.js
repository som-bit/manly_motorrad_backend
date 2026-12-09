import mongoose, { Schema } from 'mongoose';

export const guestCartMaxLines = 50;

const guestCartItemSchema = new Schema({
    slug: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1, max: 99, validate: Number.isInteger }
}, { _id: false });

// Anonymous carts are keyed by the SHA-256 of a random cookie token, never the
// token itself, and expire with MongoDB's TTL monitor.
const guestCartSchema = new Schema({
    tokenHash: { type: String, required: true, unique: true, immutable: true },
    items: {
        type: [guestCartItemSchema], default: [],
        validate: { validator: items => items.length <= guestCartMaxLines, message: 'Too many cart lines' }
    },
    revision: { type: Number, required: true, default: 0 },
    expiresAt: { type: Date, required: true }
}, { timestamps: true, versionKey: false });

guestCartSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const GuestCart = mongoose.model('GuestCart', guestCartSchema);
