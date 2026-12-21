import mongoose, { Schema } from 'mongoose';

// A decoded, validated gallery photo. Public once its product is published.
const productImageSchema = new Schema({
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true, immutable: true },
    // Present for photos kept in MongoDB; absent once a photo lives in object storage (storage.provider 'r2').
    bytes: { type: Buffer, required: function requiredInMongo() { return this.storage?.provider !== 'r2'; } },
    // 600 px WebP and the content hash; absent on photos stored before re-encoding.
    thumb: { type: Buffer },
    hash: { type: String },
    // Where the photo lives. Absent on photos stored before this field existed: those are in MongoDB.
    storage: {
        type: new Schema({
            provider: { type: String, enum: ['mongo', 'r2'], required: true },
            key: { type: String },
            thumbKey: { type: String }
        }, { _id: false }),
        default: undefined
    },
    mime: { type: String, required: true, enum: ['image/jpeg', 'image/png', 'image/webp'] }
}, { timestamps: true, versionKey: false });

productImageSchema.index({ product: 1 });

export const ProductImage = mongoose.model('ProductImage', productImageSchema);
