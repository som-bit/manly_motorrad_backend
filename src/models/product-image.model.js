import mongoose, { Schema } from 'mongoose';

// A decoded, validated gallery photo. Public once its product is published.
const productImageSchema = new Schema({
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true, immutable: true },
    bytes: { type: Buffer, required: true },
    // 600 px WebP and the content hash; absent on photos stored before re-encoding.
    thumb: { type: Buffer },
    hash: { type: String },
    mime: { type: String, required: true, enum: ['image/jpeg', 'image/png', 'image/webp'] }
}, { timestamps: true, versionKey: false });

productImageSchema.index({ product: 1 });

export const ProductImage = mongoose.model('ProductImage', productImageSchema);
