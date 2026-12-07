import mongoose, { Schema } from "mongoose";

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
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
    media: [{
        _id: false,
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
        type: new Schema({ bytes: Buffer, mime: String }, { _id: false }),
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
