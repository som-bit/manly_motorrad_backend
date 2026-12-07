import { reviewStatuses } from '../../models/reviews.models.js';
import { deleteReview, listPublishedReviews, listReviewsForOwner, moderateReview, ownReview, saveReview } from '../../services/review.service.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { pageLimit } from '../../utils/cursor-page.js';
import { productSlug } from '../../utils/customer-validation.js';
import { body, invalid, objectIdParam, queryKeys, text } from '../../utils/request-validation.js';

const ok = (res, data) => res.json(new ApiResponse(200, data));

function wholeQuery(query, key, fallback, maximum) {
    const value = query[key];
    if (value === undefined) return fallback;
    const n = Number(value);
    if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(n) || n > maximum) invalid(key, `Use a whole number from 1 to ${maximum}`);
    return n;
}

function booleanQuery(value, key) {
    if (value === undefined) return undefined;
    if (!['true', 'false'].includes(value)) invalid(key, 'Must be true or false');
    return value === 'true';
}

export const listProductReviews = asyncHandler(async (req, res) => {
    queryKeys(req.query, ['page', 'limit', 'verified']);
    return ok(res, await listPublishedReviews(productSlug(req.params.slug), {
        page: wholeQuery(req.query, 'page', 1, 1_000_000), limit: wholeQuery(req.query, 'limit', 10, 100),
        verified: booleanQuery(req.query.verified, 'verified') === true
    }));
});

export const getOwnReview = asyncHandler(async (req, res) =>
    ok(res, { review: await ownReview(productSlug(req.params.slug), req.user) }));

export const saveOwnReview = asyncHandler(async (req, res) => {
    const { rating, comment } = body(req, ['rating', 'comment']);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) invalid('rating', 'Use a whole number from 1 to 5');
    if (comment !== undefined && comment !== null && (typeof comment !== 'string' || comment.length > 1000)) {
        invalid('comment', 'Use text up to 1000 characters');
    }
    return ok(res, { review: await saveReview(productSlug(req.params.slug), req.user, { rating, comment: comment ?? undefined }) });
});

export const deleteOwnReview = asyncHandler(async (req, res) => {
    await deleteReview(productSlug(req.params.slug), req.user);
    return ok(res, { review: null });
});

export const listOwnerReviews = asyncHandler(async (req, res) => {
    const { status, productId, rating, verified, cursor } = queryKeys(req.query, ['status', 'productId', 'rating', 'verified', 'cursor', 'limit']);
    if (status !== undefined && !reviewStatuses.includes(status)) invalid('status', `Use one of ${reviewStatuses.join(', ')}`);
    if (rating !== undefined && !/^[1-5]$/.test(rating)) invalid('rating', 'Use a whole number from 1 to 5');
    return ok(res, await listReviewsForOwner({
        status, productId: productId === undefined ? undefined : objectIdParam(productId, 'productId'),
        rating: rating === undefined ? undefined : Number(rating), verified: booleanQuery(verified, 'verified'),
        cursor, limit: pageLimit(req.query.limit, 100, 30)
    }));
});

export const moderateOwnerReview = asyncHandler(async (req, res) => {
    const input = body(req, ['status', 'reply']);
    if (!Object.keys(input).length) invalid('body', 'Send status or reply');
    if (input.status !== undefined && !reviewStatuses.includes(input.status)) invalid('status', `Use one of ${reviewStatuses.join(', ')}`);
    const reply = input.reply === undefined || input.reply === null ? input.reply : text(input.reply, 'reply', 1000);
    return ok(res, { review: await moderateReview(req.user, objectIdParam(req.params.reviewId, 'reviewId'), { status: input.status, reply }) });
});
