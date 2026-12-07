import mongoose, { Schema } from 'mongoose';

export const enquiryFinishes = ['gloss_twill', 'matte_twill', 'forged_gloss', 'forged_matte', 'other'];
export const enquiryStatuses = ['submitted', 'quoted', 'accepted', 'declined', 'expired', 'withdrawn', 'closed'];
// Statuses from which the customer can still withdraw or the owner can close.
export const openEnquiryStatuses = ['submitted', 'quoted'];
export const maxEnquiryPhotos = 5;
export const maxOwnerNotes = 200;

const noteSchema = new Schema({
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    createdAt: { type: Date, required: true }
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
    closedReason: { type: String, trim: true, maxlength: 500, default: null }
}, { timestamps: true });

enquirySchema.pre('validate', function () {
    if (this.finish === 'other' && !this.finishNote) this.invalidate('finishNote', 'Describe the finish when choosing other');
    if (this.finish !== 'other' && this.finishNote) this.invalidate('finishNote', 'Only the other finish takes a note');
});

enquirySchema.index({ user: 1, createdAt: -1, _id: -1 });
enquirySchema.index({ status: 1, createdAt: -1, _id: -1 });
enquirySchema.index({ createdAt: -1, _id: -1 });

export const Enquiry = mongoose.model('Enquiry', enquirySchema);
