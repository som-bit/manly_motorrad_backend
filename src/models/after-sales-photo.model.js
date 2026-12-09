import mongoose, { Schema } from 'mongoose';

// A decoded, validated photo for one after-sales request. Served only to the
// request's customer and the owner.
const afterSalesPhotoSchema = new Schema({
    request: { type: Schema.Types.ObjectId, ref: 'AfterSalesRequest', required: true, immutable: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    bytes: { type: Buffer, required: true },
    mime: { type: String, required: true, enum: ['image/jpeg', 'image/png', 'image/webp'] }
}, { timestamps: true, versionKey: false });

afterSalesPhotoSchema.index({ request: 1 });

export const AfterSalesPhoto = mongoose.model('AfterSalesPhoto', afterSalesPhotoSchema);
