import mongoose, { Schema } from 'mongoose';

export const enquiryFinishes = ['gloss_twill', 'matte_twill', 'forged_gloss', 'forged_matte', 'other'];
export const enquiryStatuses = ['submitted', 'quoted', 'accepted', 'declined', 'expired', 'withdrawn', 'closed'];
// Not yet final: the owner can (re)quote or close, the customer can withdraw.
export const openEnquiryStatuses = ['submitted', 'quoted', 'expired', 'declined'];
// canceled: the enquiry was withdrawn or closed while the quote was live.
const quoteStatuses = ['sent', 'superseded', 'accepted', 'declined', 'expired', 'canceled'];
export const maxQuotes = 20;
export const maxEnquiryPhotos = 5;
export const maxOwnerNotes = 200;

const noteSchema = new Schema({
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    createdAt: { type: Date, required: true }
});

const paise = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
export const quoteLimits = {
    minPaymentPaise: 5000, minPricePaise: 10000, maxPricePaise: 99999999, maxValidityDays: 90
};

// Shipping is included in pricePaise. advancePaise + balancePaise = pricePaise;
// the balance is always due before dispatch.
const quoteSchema = new Schema({
    specs: { type: String, required: true, trim: true, maxlength: 4000 },
    pricePaise: paise,
    advancePaise: paise,
    balancePaise: paise,
    leadTime: {
        minDays: { type: Number, required: true, min: 1, max: 365, validate: Number.isInteger },
        maxDays: { type: Number, required: true, min: 1, max: 365, validate: Number.isInteger }
    },
    paymentTerms: { type: String, trim: true, maxlength: 500, default: null },
    validUntil: { type: Date, required: true },
    status: { type: String, enum: quoteStatuses, required: true, default: 'sent' },
    createdAt: { type: Date, required: true },
    decidedAt: { type: Date, default: null },
    // The customer's saved address chosen on accept; the order snapshots it.
    addressId: { type: Schema.Types.ObjectId, default: null },
    declineReason: { type: String, trim: true, maxlength: 500, default: null },
    // When the expiry reminder was queued; a quote is reminded once.
    reminderQueuedAt: { type: Date, default: null }
});

// A customer's request for a custom part. Reference photos live in
// EnquiryPhoto so this document stays small.
const enquirySchema = new Schema({
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    bike: {
        modelName: { type: String, required: true, trim: true, maxlength: 100 },
        modelKey: { type: String, required: true, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
        year: { type: Number, required: true, min: 1950, validate: Number.isInteger }
    },
    part: { type: String, required: true, trim: true, maxlength: 120 },
    finish: { type: String, required: true, enum: enquiryFinishes },
    finishNote: { type: String, trim: true, maxlength: 200, default: null },
    notes: { type: String, trim: true, maxlength: 2000, default: null },
    photoIds: {
        type: [{ type: Schema.Types.ObjectId, ref: 'EnquiryPhoto' }], default: [],
        validate: { validator: ids => ids.length <= maxEnquiryPhotos, message: 'Too many photos' }
    },
    status: { type: String, enum: enquiryStatuses, default: 'submitted', required: true },
    ownerNotes: {
        type: [noteSchema], default: [],
        validate: { validator: notes => notes.length <= maxOwnerNotes, message: 'Too many notes' }
    },
    quotes: {
        type: [quoteSchema], default: [],
        validate: { validator: quotes => quotes.length <= maxQuotes, message: 'Too many quotes' }
    },
    closedReason: { type: String, trim: true, maxlength: 500, default: null }
}, { timestamps: true });

enquirySchema.pre('validate', function () {
    if (this.finish === 'other' && !this.finishNote) this.invalidate('finishNote', 'Describe the finish when choosing other');
    if (this.finish !== 'other' && this.finishNote) this.invalidate('finishNote', 'Only the other finish takes a note');
});

enquirySchema.index({ user: 1, createdAt: -1, _id: -1 });
enquirySchema.index({ status: 1, createdAt: -1, _id: -1 });
enquirySchema.index({ createdAt: -1, _id: -1 });
enquirySchema.index({ status: 1, 'quotes.validUntil': 1 });

export const Enquiry = mongoose.model('Enquiry', enquirySchema);
