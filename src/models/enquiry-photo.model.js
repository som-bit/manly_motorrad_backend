import mongoose, { Schema } from 'mongoose';

// A decoded, validated reference photo for one enquiry. Served only to the
// enquiry's customer and the owner.
const enquiryPhotoSchema = new Schema({
    enquiry: { type: Schema.Types.ObjectId, ref: 'Enquiry', required: true, immutable: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    bytes: { type: Buffer, required: true },
    mime: { type: String, required: true, enum: ['image/jpeg', 'image/png', 'image/webp'] }
}, { timestamps: true, versionKey: false });

enquiryPhotoSchema.index({ enquiry: 1 });

export const EnquiryPhoto = mongoose.model('EnquiryPhoto', enquiryPhotoSchema);
