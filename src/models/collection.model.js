import mongoose, { Schema } from 'mongoose';

export const maxCollectionProducts = 200;

// A hand-picked, ordered group of products ("Track day", "BMW S 1000 RR").
// featured collections appear on the homepage in featuredRank order.
const collectionSchema = new Schema({
    slug: { type: String, required: true, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/, unique: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 2000, default: null },
    products: {
        type: [{ type: Schema.Types.ObjectId, ref: 'Product' }], default: [],
        validate: { validator: ids => ids.length <= maxCollectionProducts, message: 'Too many products' }
    },
    published: { type: Boolean, default: false },
    featured: { type: Boolean, default: false },
    featuredRank: { type: Number, default: null }
}, { timestamps: true });

collectionSchema.index({ published: 1, featured: -1, featuredRank: 1, name: 1 });
collectionSchema.index({ products: 1 });

export const Collection = mongoose.model('Collection', collectionSchema);
