import { couponKinds, createCoupon, deleteCoupon, getCoupon, listCoupons, listPublicOffers, normalizeCouponCode, updateCoupon } from '../services/owner/coupon.service.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { pageLimit } from '../utils/cursor-page.js';
import { body, invalid, objectIdParam, parseTimestamp, queryKeys, text } from '../utils/request-validation.js';

const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));
const maxPaise = 99_999_999_999;

function paise(value, field, { min = 0, nullable = false } = {}) {
    if (nullable && value === null) return null;
    if (!Number.isSafeInteger(value) || value < min || value > maxPaise) {
        invalid(field, `Use whole paise from ${min} to ${maxPaise}${nullable ? ', or null' : ''}`);
    }
    return value;
}

function count(value, field) {
    if (value === null) return null;
    if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000) invalid(field, 'Use a whole number from 1 to 1000000, or null');
    return value;
}

function date(value, field) {
    if (value === null) return null;
    const parsed = parseTimestamp(value);
    if (!parsed) invalid(field, 'Use an ISO timestamp with a time zone, or null');
    return parsed;
}

function ids(value, field) {
    if (!Array.isArray(value) || value.length > 200) invalid(field, 'Use a list of at most 200 IDs');
    const list = value.map((id, index) => objectIdParam(id, `${field}.${index}`));
    if (new Set(list).size !== list.length) invalid(field, 'List each ID once');
    return list;
}

function flag(value, field) {
    if (typeof value !== 'boolean') invalid(field, 'Must be a boolean');
    return value;
}

const mutable = ['description', 'maxDiscountPaise', 'minSubtotalPaise', 'startsAt', 'expiresAt', 'usageLimit',
    'perCustomerLimit', 'eligibleProductIds', 'eligibleCategoryIds', 'active', 'public'];

function changes(input) {
    const out = {};
    if ('description' in input) out.description = input.description === null ? null : text(input.description, 'description', 200);
    if ('maxDiscountPaise' in input) out.maxDiscountPaise = paise(input.maxDiscountPaise, 'maxDiscountPaise', { min: 1, nullable: true });
    if ('minSubtotalPaise' in input) out.minSubtotalPaise = paise(input.minSubtotalPaise, 'minSubtotalPaise');
    if ('startsAt' in input) out.startsAt = date(input.startsAt, 'startsAt');
    if ('expiresAt' in input) out.expiresAt = date(input.expiresAt, 'expiresAt');
    if ('usageLimit' in input) out.usageLimit = count(input.usageLimit, 'usageLimit');
    if ('perCustomerLimit' in input) out.perCustomerLimit = count(input.perCustomerLimit, 'perCustomerLimit');
    if ('eligibleProductIds' in input) out.eligibleProducts = ids(input.eligibleProductIds, 'eligibleProductIds');
    if ('eligibleCategoryIds' in input) out.eligibleCategories = ids(input.eligibleCategoryIds, 'eligibleCategoryIds');
    if ('active' in input) out.active = flag(input.active, 'active');
    if ('public' in input) out.public = flag(input.public, 'public');
    if (out.startsAt && out.expiresAt && out.expiresAt <= out.startsAt) invalid('expiresAt', 'Must be after startsAt');
    return out;
}

export const createOwnerCoupon = asyncHandler(async (req, res) => {
    const input = body(req, ['code', 'kind', 'value', ...mutable], ['code', 'kind']);
    const code = normalizeCouponCode(input.code);
    if (!code) invalid('code', 'Use 3 to 32 letters, digits, hyphens or underscores');
    if (!couponKinds.includes(input.kind)) invalid('kind', 'Use percent or fixed');
    const value = input.kind === 'percent'
        ? (Number.isInteger(input.value) && input.value >= 1 && input.value <= 100 ? input.value : invalid('value', 'Use a whole percent from 1 to 100'))
        : paise(input.value, 'value', { min: 100 });
    const fields = { code, kind: input.kind, value, ...changes(input) };
    if (input.kind === 'fixed' && fields.maxDiscountPaise) invalid('maxDiscountPaise', 'Only percent coupons take a cap');
    return respond(res, { coupon: await createCoupon(req.user, fields) }, 201);
});

export const updateOwnerCoupon = asyncHandler(async (req, res) => {
    const id = objectIdParam(req.params.couponId, 'couponId');
    const input = body(req, mutable);
    if (!Object.keys(input).length) invalid('body', 'At least one coupon field is required');
    return respond(res, { coupon: await updateCoupon(req.user, id, changes(input)) });
});

export const listOwnerCoupons = asyncHandler(async (req, res) => {
    const { active, cursor } = queryKeys(req.query, ['active', 'cursor', 'limit']);
    if (active !== undefined && !['true', 'false'].includes(active)) invalid('active', 'Must be true or false');
    const limit = pageLimit(req.query.limit, 100, 30);
    return respond(res, await listCoupons({ active: active === undefined ? undefined : active === 'true', cursor, limit }));
});

export const getOwnerCoupon = asyncHandler(async (req, res) =>
    respond(res, { coupon: await getCoupon(objectIdParam(req.params.couponId, 'couponId')) }));

export const deleteOwnerCoupon = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    return respond(res, await deleteCoupon(req.user, objectIdParam(req.params.couponId, 'couponId')));
});

export const listOffers = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    return respond(res, { offers: await listPublicOffers() });
});
