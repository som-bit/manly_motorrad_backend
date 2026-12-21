import mongoose, { Schema } from "mongoose";

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const skuPattern = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
export const productWeaves = ['twill_2x2', 'plain_1x1', 'forged', 'unidirectional', 'other'];
export const productFinishes = ['gloss', 'matte', 'satin', 'other'];
export const maxProductImages = 10;
export const maxFitmentEntries = 50;

const specsSchema = new Schema({
    weave: { type: String, enum: [...productWeaves, null], default: null },
    finish: { type: String, enum: [...productFinishes, null], default: null },
    dimensions: {
        type: new Schema({
            lengthMm: { type: Number, min: 0, default: null },
            widthMm: { type: Number, min: 0, default: null },
            heightMm: { type: Number, min: 0, default: null },
            weightGrams: { type: Number, min: 0, default: null }
        }, { _id: false }),
        default: null
    },
    warranty: {
        type: new Schema({
            months: { type: Number, min: 0, max: 120, validate: Number.isInteger, required: true },
            terms: { type: String, trim: true, maxlength: 1000, default: null }
        }, { _id: false }),
        default: null
    }
}, { _id: false });
const publicCatalogSchema = new Schema({
    name: { type: String, trim: true },
    description: { type: String, default: null },
    category: { type: Schema.Types.ObjectId, ref: 'Categories', default: null },
    fitment: {
        status: { type: String, enum: ['known', 'unknown'], default: 'unknown' },
        entries: [{
            _id: false,
            model: { type: String, match: slugPattern, required: true },
            modelName: { type: String, required: true },
            years: { type: [Number], default: null },
            variant: { type: String, default: null }
        }],
        notes: { type: String, default: null }
    },
    instagramUrl: { type: String, default: null },
    instagramCredit: { type: String, trim: true, maxlength: 80, default: null },
    instagramEmbedEnabled: { type: Boolean, default: false },
    installationNotes: { type: String, default: null },
    specs: { type: specsSchema, default: null },
    media: [{
        _id: false,
        // Gallery photos live in ProductImage; the legacy catalogue photo has none.
        imageId: { type: Schema.Types.ObjectId, default: null },
        // Content hash of the stored photo; public URLs carry it as ?v= so they can be cached forever.
        version: { type: String, default: null },
        // Set when the photo lives in object storage: responses then use the CDN URL built from these keys.
        storage: {
            type: new Schema({ provider: { type: String, enum: ['r2'], required: true }, key: String, thumbKey: String }, { _id: false }),
            default: undefined
        },
        url: { type: String, required: true },
        alt: { type: String, required: true },
        credit: {
            name: { type: String, required: true },
            url: { type: String, default: null }
        }
    }],
    price: {
        type: new Schema({
            amount: { type: Number, min: 0, required: true },
            currency: { type: String, match: /^[A-Z]{3}$/, required: true }
        }, { _id: false }),
        default: null
    },
    availability: {
        type: String,
        enum: ['in_stock', 'out_of_stock', 'made_to_order', 'coming_soon', null],
        default: null
    },
    leadTime: {
        type: new Schema({
            minDays: { type: Number, min: 0, required: true },
            maxDays: { type: Number, min: 0, required: true },
            note: { type: String, default: null }
        }, { _id: false }),
        default: null
    }
}, { _id: false });

const productSchema = new Schema({
    // Existing records are never implicitly published. Slugs are assigned once.
    slug: { type: String, match: slugPattern, immutable: true },
    publicationState: {
        type: String,
        enum: ['draft', 'published', 'unpublished', 'archived'],
        default: 'draft'
    },
    publicCatalog: { type: publicCatalogSchema, default: undefined },
    catalogueImage: {
        type: new Schema({ bytes: Buffer, mime: String, thumb: Buffer, hash: String }, { _id: false }),
        select: false
    },
    name: {
        type: String,
        required: true,
        trim: true
    },
    description: {
        type: String,
        trim: true
    },
    category: {
        type: Schema.Types.ObjectId,
        ref: 'Categories',
        required: true
    },
    price: {
        type: Number,
        required: true
    },
    images: [
        {
            type: String,
            trim: true,
            required: true
        }
    ],
    stock: {
        type: Number,
        required: true,
        default: 0
    },
    automaticSellout: { type: Boolean, select: false },
    sku: { type: String, match: skuPattern, default: undefined },
    featured: { type: Boolean, default: false },
    // Published products sort by featuredRank (ascending) in the featured order.
    featuredRank: { type: Number, default: null },
    // null uses the store-wide threshold from StoreSettings.
    lowStockThreshold: { type: Number, min: 0, validate: value => value === null || Number.isSafeInteger(value), default: null },
    availability: {
        type: Boolean,
        default: true,
        required: true
    },
    rating: {
        type: Number,
        default: 0
    },
    numReviews: {
        type: Number,
        default: 0
    },
    reviews: [
        {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Review'
        }
    ]
}, { timestamps: true });

productSchema.index({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $type: 'string' } } });
productSchema.index({ sku: 1 }, { unique: true, partialFilterExpression: { sku: { $type: 'string' } } });
productSchema.index({ featured: -1, featuredRank: 1, slug: 1, _id: 1 }, { partialFilterExpression: { publicationState: 'published' } });
productSchema.index({ updatedAt: -1, _id: -1 });
productSchema.index({ 'publicCatalog.availability': 1, stock: 1, _id: 1 }, {
    partialFilterExpression: { publicationState: 'published' }
});
// Catalogue sorts: price and newest, restricted to published products.
productSchema.index({ 'publicCatalog.price.amount': 1, _id: 1 }, { partialFilterExpression: { publicationState: 'published' } });
productSchema.index({ createdAt: -1, _id: -1 }, { partialFilterExpression: { publicationState: 'published' } });
productSchema.pre('validate', function () {
    if (this.publicationState === 'published') {
        if (!this.slug) this.invalidate('slug', 'Published products require a stable slug');
        if (!this.publicCatalog?.name) this.invalidate('publicCatalog.name', 'Published products require an approved public name');
    }
    const catalog = this.publicCatalog;
    if (catalog && !catalog.instagramUrl) {
        if (catalog.instagramCredit) this.invalidate('publicCatalog.instagramCredit', 'Instagram credit requires an Instagram URL');
        if (catalog.instagramEmbedEnabled) this.invalidate('publicCatalog.instagramEmbedEnabled', 'Enabling an Instagram embed requires an Instagram URL');
    }
    const leadTime = this.publicCatalog?.leadTime;
    if (leadTime && (!Number.isInteger(leadTime.minDays) || !Number.isInteger(leadTime.maxDays) || leadTime.maxDays < leadTime.minDays)) {
        this.invalidate('publicCatalog.leadTime', 'Lead time requires ordered whole calendar days');
    }
});

export const Product = mongoose.model("Product", productSchema);
