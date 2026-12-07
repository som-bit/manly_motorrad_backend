import mongoose, { Schema } from 'mongoose';

export const storeDefaults = Object.freeze({ businessDisplayName: 'Manly Motorrad',
    supportEmail: null, whatsappNumber: null, instagram: null, youtube: null });
const schema = new Schema({
    _id: { type: String, default: 'store' },
    businessDisplayName: { type: String, required: true, maxlength: 200, default: storeDefaults.businessDisplayName },
    supportEmail: { type: String, default: null },
    whatsappNumber: { type: String, default: null },
    instagram: { type: String, default: null },
    youtube: { type: String, default: null },
    // Owner-only settings below; never part of the public store settings.
    lowStockThreshold: { type: Number, min: 0, max: 100000, validate: Number.isSafeInteger, default: 5 }
}, { timestamps: true });
export const StoreSettings = mongoose.model('StoreSettings', schema);
