import { Product } from '../../models/product.models.js';
import { Review } from '../../models/reviews.models.js';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { productSlug } from '../../utils/customer-validation.js';
import { body, invalid } from '../../utils/request-validation.js';
import { log } from '../../utils/logger.js';

const ok = (res, data) => res.json(new ApiResponse(200, data));

async function findProduct(req, publishedOnly) {
    const slug = productSlug(req.params.slug);
    return Product.findOne({ slug, ...(publishedOnly && { publicationState: 'published' }) }).select('_id').lean();
}

function serialize(review, username) {
    if (!review) return null;
    return {
        id: String(review._id), authorName: username ?? null,
        rating: review.rating, comment: review.comment ?? null,
        createdAt: review.createdAt, updatedAt: review.updatedAt ?? review.createdAt
    };
}

function pagination(query) {
    for (const key of Object.keys(query)) {
        if (!['page', 'limit'].includes(key)) invalid(key, 'Unsupported parameter');
    }
    function integer(key, fallback, maximum) {
        const value = query[key];
        if (value === undefined) return fallback;
        const n = Number(value);
        if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(n) || n > maximum) {
            invalid(key, `Use a whole number from 1 to ${maximum}`);
        }
        return n;
    }
    return { page: integer('page', 1, 1_000_000), limit: integer('limit', 10, 100) };
}

export const listProductReviews = asyncHandler(async (req, res) => {
    const { page, limit } = pagination(req.query);
    const product = await findProduct(req, true);
    if (!product) throw new ApiError(404, 'Product not found');

    const [{ reviews, totals }] = await Review.aggregate([
        { $match: { product: product._id } },
        { $sort: { createdAt: -1, _id: -1 } },
        { $facet: {
            reviews: [
                { $skip: (page - 1) * limit },
                { $limit: limit },
                { $project: { user: 1, rating: 1, comment: 1, createdAt: 1, updatedAt: 1 } }
            ],
            totals: [{ $group: { _id: null, averageRating: { $avg: '$rating' }, reviewCount: { $sum: 1 } } }]
        } }
    ]);
    const authors = reviews.length
        ? await User.find({ _id: { $in: reviews.map(review => review.user) } }).select('username').lean()
        : [];
    const usernames = new Map(authors.map(user => [String(user._id), user.username]));
    const { averageRating, reviewCount } = totals[0] ?? { averageRating: null, reviewCount: 0 };
    return ok(res, {
        reviews: reviews.map(review => serialize(review, usernames.get(String(review.user)))),
        summary: { averageRating, reviewCount },
        pagination: { page, limit, total: reviewCount, totalPages: Math.ceil(reviewCount / limit) }
    });
});

export const getOwnReview = asyncHandler(async (req, res) => {
    const product = await findProduct(req, false);
    const review = product ? await Review.findOne({ product: product._id, user: req.user._id }).lean() : null;
    return ok(res, { review: serialize(review, req.user.username) });
});

export const saveOwnReview = asyncHandler(async (req, res) => {
    const { rating, comment } = body(req, ['rating', 'comment']);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) invalid('rating', 'Use a whole number from 1 to 5');
    if (comment !== undefined && (typeof comment !== 'string' || comment.length > 1000)) {
        invalid('comment', 'Use text up to 1000 characters');
    }
    const product = await findProduct(req, true);
    if (!product) {
        log('info', 'customer.review_rejected', { reason: 'product_unavailable' });
        throw new ApiError(404, 'Product not found');
    }
    await Review.init();
    const filter = { product: product._id, user: req.user._id };
    const update = { $set: { rating, comment: comment?.trim() || null } };
    const options = { new: true, runValidators: true };
    let review;
    try {
        review = await Review.findOneAndUpdate(filter, update, { ...options, upsert: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        review = await Review.findOneAndUpdate(filter, update, options);
        if (!review) throw new ApiError(409, 'Review changed concurrently. Retry the request');
    }
    log('info', 'customer.review_saved');
    return ok(res, { review: serialize(review, req.user.username) });
});

export const deleteOwnReview = asyncHandler(async (req, res) => {
    const product = await findProduct(req, false);
    if (product) await Review.deleteOne({ product: product._id, user: req.user._id });
    log('info', 'customer.review_deleted');
    return ok(res, { review: null });
});
