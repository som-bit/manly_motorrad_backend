import mongoose, { Schema } from 'mongoose';

export const storeDefaults = Object.freeze({ businessDisplayName: 'Manly Motorrad',
    supportEmail: null, whatsappNumber: null, instagram: null, youtube: null });
// How listed prices are charged. Checkout stays closed until one is chosen.
export const priceModes = Object.freeze(['final_inr']);
export const maxFlatShippingPaise = 10_000_000;
const schema = new Schema({
    _id: { type: String, default: 'store' },
    businessDisplayName: { type: String, required: true, maxlength: 200, default: storeDefaults.businessDisplayName },
    supportEmail: { type: String, default: null },
    whatsappNumber: { type: String, default: null },
    instagram: { type: String, default: null },
    youtube: { type: String, default: null },
    // Owner-only settings below; never part of the public store settings.
    lowStockThreshold: { type: Number, min: 0, max: 100000, validate: Number.isSafeInteger, default: 5 },
    // Days after delivery during which returns and exchanges may be requested.
    returnWindowDays: { type: Number, min: 0, max: 365, validate: Number.isSafeInteger, default: 7 },
    // Seller details printed on invoices. gstRatePercent null issues invoices
    // without a tax breakdown (for example before GST registration).
    invoice: {
        type: new Schema({
            legalName: { type: String, trim: true, maxlength: 200, default: null },
            gstin: { type: String, match: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, default: null },
            addressLines: { type: [{ type: String, trim: true, maxlength: 200 }], default: [] },
            stateCode: { type: String, match: /^[0-9]{2}$/, default: null },
            email: { type: String, default: null },
            phone: { type: String, default: null },
            hsnCode: { type: String, match: /^[0-9]{4,8}$/, default: null },
            shippingSac: { type: String, match: /^[0-9]{4,8}$/, default: null },
            gstRatePercent: { type: Number, min: 0, max: 28, default: null },
            prefix: { type: String, match: /^[A-Z0-9]{1,8}$/, default: 'MM' },
            terms: { type: String, trim: true, maxlength: 1000, default: null }
        }, { _id: false }),
        default: () => ({})
    },
    // Checkout shipping. A null field falls back to its CHECKOUT_* variable.
    shipping: {
        type: new Schema({
            priceMode: { type: String, enum: [...priceModes, null], default: null },
            flatShippingPaise: {
                type: Number, min: 0, max: maxFlatShippingPaise, default: null,
                validate: value => value === null || Number.isSafeInteger(value)
            },
            // ALL_INDIA, or PIN codes joined with commas.
            serviceablePincodes: { type: String, match: /^(ALL_INDIA|[1-9][0-9]{5}(,[1-9][0-9]{5})*)$/, default: null }
        }, { _id: false }),
        default: () => ({})
    }
}, { timestamps: true });
export const StoreSettings = mongoose.model('StoreSettings', schema);
