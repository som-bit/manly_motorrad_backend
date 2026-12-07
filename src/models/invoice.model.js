import mongoose, { Schema } from 'mongoose';

const paise = { type: Number, required: true, validate: Number.isSafeInteger };

const lineSchema = new Schema({
    description: { type: String, required: true },
    sku: { type: String, default: null },
    hsnCode: { type: String, default: null },
    quantity: { type: Number, required: true },
    unitPricePaise: paise,
    // Tax-inclusive amount after any discount share.
    amountPaise: paise,
    discountPaise: paise,
    taxablePaise: paise,
    gstRatePercent: { type: Number, default: null },
    cgstPaise: paise,
    sgstPaise: paise,
    igstPaise: paise
}, { _id: false });

const partySchema = new Schema({
    name: { type: String, default: null },
    gstin: { type: String, default: null },
    addressLines: { type: [String], default: [] },
    stateCode: { type: String, default: null },
    stateName: { type: String, default: null },
    email: { type: String, default: null },
    phone: { type: String, default: null }
}, { _id: false });

// An immutable tax invoice for a paid order or a fully paid custom order.
// Numbers run per Indian financial year without gaps: PREFIX/2026-27/000001.
const invoiceSchema = new Schema({
    number: { type: String, required: true, unique: true, immutable: true },
    financialYear: { type: String, required: true, immutable: true },
    sequence: { type: Number, required: true, immutable: true },
    sourceType: { type: String, enum: ['order', 'custom_order'], required: true, immutable: true },
    source: { type: Schema.Types.ObjectId, required: true, immutable: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    issuedAt: { type: Date, required: true, immutable: true },
    seller: { type: partySchema, required: true, immutable: true },
    buyer: { type: partySchema, required: true, immutable: true },
    placeOfSupply: { type: String, default: null, immutable: true },
    intraState: { type: Boolean, required: true, immutable: true },
    lines: { type: [lineSchema], required: true, immutable: true },
    couponCode: { type: String, default: null, immutable: true },
    totals: {
        type: new Schema({
            discountPaise: paise, taxablePaise: paise, cgstPaise: paise, sgstPaise: paise, igstPaise: paise, totalPaise: paise
        }, { _id: false }),
        required: true, immutable: true
    },
    terms: { type: String, default: null, immutable: true }
}, { timestamps: true, versionKey: false });

invoiceSchema.index({ sourceType: 1, source: 1 }, { unique: true });
invoiceSchema.index({ issuedAt: -1, _id: -1 });
invoiceSchema.index({ createdAt: -1, _id: -1 });

export const Invoice = mongoose.model('Invoice', invoiceSchema);
