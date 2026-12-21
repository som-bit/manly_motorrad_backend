import { Coupon, couponCodePattern } from '../../models/coupon.model.js';
import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { log } from '../../utils/logger.js';
import { recordAudit } from './audit.service.js';

export { couponKinds } from '../../models/coupon.model.js';

const messages = {
    coupon_invalid: 'This coupon code is not valid',
    coupon_not_started: 'This coupon is not active yet',
    coupon_expired: 'This coupon has expired',
    coupon_exhausted: 'This coupon has been fully redeemed',
    coupon_already_used: 'You have already used this coupon',
    coupon_min_subtotal: 'The cart total is below this coupon\'s minimum',
    coupon_not_applicable: 'This coupon does not apply to these products'
};

function couponConflict(code) {
    log('debug', 'checkout.coupon_rejected', { code });
    return new ApiError(409, messages[code], [{ field: 'couponCode', message: messages[code], code }]);
}

export function normalizeCouponCode(value) {
    const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return couponCodePattern.test(code) ? code : null;
}

// Orders that hold a coupon use: unpaid reservations and paid orders.
const holdsUse = { ...checkoutOrderFilter, status: { $in: ['pending_payment', 'payment_processing', 'paid'] } };

function discountFor(coupon, eligibleSubtotalPaise) {
    if (coupon.kind === 'fixed') return Math.min(coupon.value, eligibleSubtotalPaise);
    const percent = Math.floor(eligibleSubtotalPaise * coupon.value / 100);
    return coupon.maxDiscountPaise ? Math.min(percent, coupon.maxDiscountPaise) : percent;
}

async function eligibleSubtotal(coupon, items, session) {
    if (!coupon.eligibleProducts.length && !coupon.eligibleCategories.length) {
        return items.reduce((sum, item) => sum + item.lineTotalPaise, 0);
    }
    const slugs = items.map(item => item.product.slug);
    const products = await Product.find({ slug: { $in: slugs } }).select('slug category publicCatalog.category').session(session).lean();
    const productIds = new Set(coupon.eligibleProducts.map(String));
    const categoryIds = new Set(coupon.eligibleCategories.map(String));
    const eligible = new Set(products.filter(product => productIds.has(String(product._id)) ||
        categoryIds.has(String(product.publicCatalog?.category ?? product.category))).map(product => product.slug));
    return items.filter(item => eligible.has(item.product.slug)).reduce((sum, item) => sum + item.lineTotalPaise, 0);
}

// Returns the quote adjust hook for a code. userId is null for guests, whose
// per-customer limit is checked at checkout.
export function couponAdjuster(code, userId = null) {
    return async (subtotalPaise, items, session = null) => {
        const coupon = await Coupon.findOne({ code, active: true }).session(session).lean();
        if (!coupon) throw couponConflict('coupon_invalid');
        const now = new Date();
        // Private codes do not reveal that they exist outside their window.
        if (coupon.startsAt && coupon.startsAt > now) throw couponConflict(coupon.public ? 'coupon_not_started' : 'coupon_invalid');
        if (coupon.expiresAt && coupon.expiresAt <= now) throw couponConflict(coupon.public ? 'coupon_expired' : 'coupon_invalid');
        if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) throw couponConflict('coupon_exhausted');
        if (userId && coupon.perCustomerLimit !== null) {
            const used = await Order.countDocuments({ ...holdsUse, user: userId, 'coupon.code': code }).session(session);
            if (used >= coupon.perCustomerLimit) throw couponConflict('coupon_already_used');
        }
        if (subtotalPaise < coupon.minSubtotalPaise) throw couponConflict('coupon_min_subtotal');
        const eligiblePaise = await eligibleSubtotal(coupon, items, session);
        const discountPaise = discountFor(coupon, eligiblePaise);
        if (discountPaise <= 0) throw couponConflict('coupon_not_applicable');
        return {
            discountPaise,
            coupon: { code: coupon.code, kind: coupon.kind, value: coupon.value, description: coupon.description ?? null }
        };
    };
}

// Takes one use inside the checkout transaction; fails when the limit is reached.
export async function claimCouponUse(code, session) {
    const result = await Coupon.updateOne({
        code, active: true, $or: [{ usageLimit: null }, { $expr: { $lt: ['$usedCount', '$usageLimit'] } }]
    }, { $inc: { usedCount: 1 } }, { session });
    if (!result.modifiedCount) throw couponConflict('coupon_exhausted');
}

export async function releaseCouponUse(code, session) {
    await Coupon.updateOne({ code, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } }, { session });
}

const iso = date => date?.toISOString() ?? null;
function ownerView(coupon, stats = null) {
    return {
        id: String(coupon._id), code: coupon.code, description: coupon.description ?? null, kind: coupon.kind,
        value: coupon.value, maxDiscountPaise: coupon.maxDiscountPaise ?? null, minSubtotalPaise: coupon.minSubtotalPaise ?? 0,
        startsAt: iso(coupon.startsAt), expiresAt: iso(coupon.expiresAt), usageLimit: coupon.usageLimit ?? null,
        perCustomerLimit: coupon.perCustomerLimit ?? null, usedCount: coupon.usedCount ?? 0,
        eligibleProductIds: (coupon.eligibleProducts ?? []).map(String),
        eligibleCategoryIds: (coupon.eligibleCategories ?? []).map(String),
        active: coupon.active === true, public: coupon.public === true,
        ...(stats && { redemptions: stats }),
        createdAt: iso(coupon.createdAt), updatedAt: iso(coupon.updatedAt)
    };
}

async function requireCoupon(id) {
    const coupon = await Coupon.findById(id).lean();
    if (!coupon) throw new ApiError(404, 'Coupon not found');
    return coupon;
}

async function checkReferences(fields) {
    if (fields.eligibleProducts?.length) {
        const found = await Product.countDocuments({ _id: { $in: fields.eligibleProducts } });
        if (found !== fields.eligibleProducts.length) throw new ApiError(400, 'Invalid request', [{ field: 'eligibleProductIds', message: 'Every product must exist' }]);
    }
}

export async function listCoupons({ active, cursor, limit }) {
    const filter = {};
    if (active !== undefined) filter.active = active;
    if (cursor) filter.$or = cursorFilter(cursor);
    const rows = await Coupon.find(filter).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return { coupons: page.map(coupon => ownerView(coupon)), nextCursor };
}

export async function getCoupon(id) {
    const coupon = await requireCoupon(id);
    const [stats] = await Order.aggregate([
        { $match: { ...checkoutOrderFilter, status: 'paid', 'coupon.code': coupon.code } },
        { $group: { _id: null, paidOrders: { $sum: 1 }, discountPaise: { $sum: '$discountPaise' }, revenuePaise: { $sum: '$totalPaise' } } }
    ]);
    return ownerView(coupon, {
        paidOrders: stats?.paidOrders ?? 0, discountPaise: stats?.discountPaise ?? 0, revenuePaise: stats?.revenuePaise ?? 0
    });
}

export async function createCoupon(actor, fields) {
    await checkReferences(fields);
    let coupon;
    try {
        coupon = await Coupon.create(fields);
    } catch (error) {
        if (error.code === 11000) {
            const message = 'A coupon with this code already exists';
            throw new ApiError(409, message, [{ field: 'code', message, code: 'coupon_exists' }]);
        }
        throw error;
    }
    await recordAudit(actor, 'coupon.created', { type: 'coupon', id: coupon._id }, { kind: coupon.kind, value: coupon.value });
    return ownerView(coupon.toObject());
}

// Code, kind and value are fixed once created so redeemed orders stay explainable.
export async function updateCoupon(actor, id, changes) {
    await requireCoupon(id);
    await checkReferences(changes);
    const saved = await Coupon.findByIdAndUpdate(id, { $set: changes }, { returnDocument: 'after', runValidators: true }).lean();
    if (!saved) throw new ApiError(404, 'Coupon not found');
    await recordAudit(actor, 'coupon.updated', { type: 'coupon', id }, { fieldCount: Object.keys(changes).length });
    return ownerView(saved);
}

// A coupon can be deleted only if no order, paid, unpaid or canceled, ever
// cited it; otherwise deactivate it so past orders stay explainable.
export async function deleteCoupon(actor, id) {
    const coupon = await requireCoupon(id);
    const message = 'This coupon has been used; deactivate it instead';
    const used = coupon.usedCount > 0 || await Order.exists({ 'coupon.code': coupon.code });
    const result = used ? { deletedCount: 0 } : await Coupon.deleteOne({ _id: id, usedCount: 0 });
    if (!result.deletedCount) throw new ApiError(409, message, [{ field: 'couponId', message, code: 'coupon_used' }]);
    await recordAudit(actor, 'coupon.deleted', { type: 'coupon', id }, { kind: coupon.kind });
    return { id: String(id) };
}

// Active public coupons that have started and not expired, for the offers page.
export async function listPublicOffers() {
    const now = new Date();
    const rows = await Coupon.find({
        active: true, public: true,
        $and: [
            { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
            { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }
        ]
    }).sort({ expiresAt: 1, _id: 1 }).limit(50).lean();
    return rows.filter(coupon => coupon.usageLimit === null || coupon.usedCount < coupon.usageLimit).map(coupon => ({
        code: coupon.code, description: coupon.description ?? null, kind: coupon.kind, value: coupon.value,
        maxDiscountPaise: coupon.maxDiscountPaise ?? null, minSubtotalPaise: coupon.minSubtotalPaise ?? 0,
        expiresAt: iso(coupon.expiresAt), restricted: coupon.eligibleProducts.length + coupon.eligibleCategories.length > 0
    }));
}
