import mongoose from 'mongoose';

const reviewSchema = new mongoose.Schema({
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    product: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Product',
        required: true
    },
    rating: {
        type: Number,
        required: true,
        min: 1,
        max: 5,
        validate: Number.isInteger
    },
    comment: {
        type: String,
        trim: true,
        maxlength: 1000
    },
    createdAt: {
        type: Date,
        default: Date.now
    },
    // true when the author had a paid, uncanceled order for the product when writing.
    verifiedPurchase: { type: Boolean, default: false },
    // hidden reviews are kept but not shown or counted publicly.
    status: { type: String, enum: ['published', 'hidden'], default: 'published' },
    // Set when the author deletes a hidden review: the record stays so that
    // writing again cannot undo the moderation.
    deletedByAuthorAt: { type: Date, default: undefined },
    ownerReply: {
        type: new mongoose.Schema({
            text: { type: String, trim: true, maxlength: 1000, required: true },
            repliedAt: { type: Date, required: true }
        }, { _id: false }),
        default: null
    }
}, { timestamps: true });

reviewSchema.index({ product: 1, user: 1 }, { unique: true });
reviewSchema.index({ product: 1, createdAt: -1, _id: -1 });
reviewSchema.index({ product: 1, status: 1, createdAt: -1, _id: -1 });
reviewSchema.index({ createdAt: -1, _id: -1 });
reviewSchema.index({ status: 1, createdAt: -1, _id: -1 });

export const reviewStatuses = ['published', 'hidden'];
export const Review = mongoose.model('Review', reviewSchema);
