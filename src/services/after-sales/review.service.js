import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { Product } from '../../models/product.models.js';
import { Review } from '../../models/reviews.models.js';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { log } from '../../utils/logger.js';
import { recordAudit } from '../owner/audit.service.js';
import { reviewLifecycle } from './review.state.js';

export { reviewStatuses } from '../../models/reviews.models.js';

// Reviews stored before moderation existed have no status and count as published.
// A review its author deleted is never visible.
const visible = { status: { $ne: 'hidden' }, deletedByAuthorAt: null };

async function findProduct(slug, publishedOnly) {
    return Product.findOne({ slug, ...(publishedOnly && { publicationState: 'published' }) }).select('_id name slug').lean();
}

const iso = date => (date instanceof Date ? date.toISOString() : date ?? null);
const reply = review => review.ownerReply ? { text: review.ownerReply.text, repliedAt: iso(review.ownerReply.repliedAt) } : null;

function reviewView(review, username) {
    if (!review) return null;
    return {
        id: String(review._id), authorName: username ?? null,
        rating: review.rating, comment: review.comment ?? null, verifiedPurchase: review.verifiedPurchase === true,
        ownerReply: reply(review), createdAt: iso(review.createdAt), updatedAt: iso(review.updatedAt ?? review.createdAt)
    };
}

async function usernames(reviews) {
    if (!reviews.length) return new Map();
    const authors = await User.find({ _id: { $in: reviews.map(review => review.user) } }).select('username').lean();
    return new Map(authors.map(user => [String(user._id), user.username]));
}

export async function listPublishedReviews(slug, { page, limit, verified }) {
    const product = await findProduct(slug, true);
    if (!product) throw new ApiError(404, 'Product not found');
    const match = { product: product._id, ...visible, ...(verified && { verifiedPurchase: true }) };
    const [{ reviews, totals }] = await Review.aggregate([
        { $match: match },
        { $sort: { createdAt: -1, _id: -1 } },
        { $facet: {
            reviews: [
                { $skip: (page - 1) * limit },
                { $limit: limit },
                { $project: { user: 1, rating: 1, comment: 1, verifiedPurchase: 1, ownerReply: 1, createdAt: 1, updatedAt: 1 } }
            ],
            totals: [{ $group: { _id: null, averageRating: { $avg: '$rating' }, reviewCount: { $sum: 1 } } }]
        } }
    ]);
    const names = await usernames(reviews);
    const { averageRating, reviewCount } = totals[0] ?? { averageRating: null, reviewCount: 0 };
    return {
        reviews: reviews.map(review => reviewView(review, names.get(String(review.user)))),
        summary: { averageRating, reviewCount },
        pagination: { page, limit, total: reviewCount, totalPages: Math.ceil(reviewCount / limit) }
    };
}

export async function ownReview(slug, user) {
    const product = await findProduct(slug, false);
    const review = product ? await Review.findOne({ product: product._id, user: user._id, deletedByAuthorAt: null }).lean() : null;
    return reviewView(review, user.username);
}

async function purchased(userId, productId) {
    return Boolean(await Order.exists({
        ...checkoutOrderFilter, user: userId, status: 'paid', canceledAfterPaymentAt: null, 'items.product': productId
    }));
}

// Creates or replaces the customer's review. Moderation status and the owner's
// reply stay; the verified flag is recomputed on each save.
export async function saveReview(slug, user, { rating, comment }) {
    const product = await findProduct(slug, true);
    if (!product) {
        log('info', 'customer.review_rejected', { reason: 'product_unavailable' });
        throw new ApiError(404, 'Product not found');
    }
    await Review.init();
    const filter = { product: product._id, user: user._id };
    const update = {
        $set: { rating, comment: comment?.trim() || null, verifiedPurchase: await purchased(user._id, product._id) },
        $unset: { deletedByAuthorAt: 1 }
    };
    const options = { returnDocument: 'after', runValidators: true };
    let review;
    try {
        review = await Review.findOneAndUpdate(filter, update, { ...options, upsert: true }).lean();
    } catch (error) {
        if (error.code !== 11000) throw error;
        review = await Review.findOneAndUpdate(filter, update, options).lean();
        if (!review) throw new ApiError(409, 'Review changed concurrently. Retry the request');
    }
    log('info', 'customer.review_saved', { verified: review.verifiedPurchase });
    return reviewView(review, user.username);
}

// A hidden review keeps its record (and its status) so it cannot be deleted
// and written again as a published one. Each write is conditional on the
// status just read; if moderation changed it in between, read again.
async function deleteOnce(review) {
    if (review.status === 'hidden') {
        const result = await Review.updateOne({ _id: review._id, status: 'hidden', deletedByAuthorAt: null },
            { $set: { comment: null, deletedByAuthorAt: new Date() } });
        return result.modifiedCount === 1;
    }
    const result = await Review.deleteOne({ _id: review._id, status: { $ne: 'hidden' }, deletedByAuthorAt: null });
    return result.deletedCount === 1;
}

export async function deleteReview(slug, user) {
    const product = await findProduct(slug, false);
    if (!product) return;
    for (let attempt = 0; attempt < 3; attempt++) {
        const review = await Review.findOne({ product: product._id, user: user._id, deletedByAuthorAt: null })
            .select('_id status').lean();
        if (!review) return;
        if (await deleteOnce(review)) {
            log('info', 'customer.review_deleted', { hidden: review.status === 'hidden' });
            return;
        }
    }
    throw new ApiError(409, 'Review changed concurrently. Retry the request');
}

function ownerReviewView(review, product, username) {
    return {
        ...reviewView(review, username), status: review.status ?? 'published',
        product: product ? { id: String(product._id), name: product.name, slug: product.slug } : null
    };
}

export async function listReviewsForOwner({ status, productId, rating, verified, cursor, limit }) {
    const conditions = [];
    if (status === 'hidden') conditions.push({ status: 'hidden' });
    if (status === 'published') conditions.push(visible);
    if (productId) conditions.push({ product: productId });
    if (rating) conditions.push({ rating });
    if (verified !== undefined) conditions.push({ verifiedPurchase: verified ? true : { $ne: true } });
    if (cursor) conditions.push({ $or: cursorFilter(cursor) });
    const rows = await Review.find(conditions.length ? { $and: conditions } : {}).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    const [names, products] = await Promise.all([
        usernames(page),
        Product.find({ _id: { $in: page.map(review => review.product) } }).select('name slug').lean()
    ]);
    const byId = new Map(products.map(product => [String(product._id), product]));
    return {
        reviews: page.map(review => ownerReviewView(review, byId.get(String(review.product)), names.get(String(review.user)))),
        nextCursor
    };
}

// changes: { status?, reply? (string, or null to remove) }
export async function moderateReview(actor, id, changes) {
    const set = {};
    if (changes.reply !== undefined) set.ownerReply = changes.reply === null ? null : { text: changes.reply, repliedAt: new Date() };
    const review = changes.status === undefined
        ? await Review.findOneAndUpdate({ _id: id }, { $set: set }, { returnDocument: 'after', runValidators: true }).lean()
        : await reviewLifecycle.transition({ _id: id }, changes.status, { anyFrom: true, set });
    if (!review) {
        if (!await Review.exists({ _id: id })) throw new ApiError(404, 'Review not found');
        const message = 'The author deleted this review; it cannot be published';
        throw new ApiError(409, message, [{ field: 'status', message, code: 'review_deleted_by_author' }]);
    }
    await recordAudit(actor, 'review.moderated', { type: 'review', id },
        { status: review.status, replied: changes.reply === undefined ? undefined : changes.reply !== null });
    const [names, product] = await Promise.all([usernames([review]), Product.findById(review.product).select('name slug').lean()]);
    return ownerReviewView(review, product, names.get(String(review.user)));
}
