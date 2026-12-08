import { GuestCart, guestCartMaxLines } from '../models/guest-cart.model.js';
import { User } from '../models/user.model.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { hashSecret, randomSecret } from '../utils/auth-session.js';
import { cartBlock, cartQuantity, cartView, maxLineQuantity, productIndex, productSummary, requireCartLine } from '../utils/cart-lines.js';
import { productSlug } from '../utils/customer-validation.js';
import { errorKind, log } from '../utils/logger.js';
import { body, invalid, queryKeys } from '../utils/request-validation.js';
import { quoteLines, serviceability } from '../services/checkout-quote.service.js';
import { couponAdjuster } from '../services/owner/coupon.service.js';
import { couponCodeInput } from './user_controllers/customer-collections.controller.js';
import { isIndianPincode } from '../utils/customer-validation.js';
import { config } from '../config.js';

const guestCartCookie = 'manly_guest_cart';
const lifetimeMs = 30 * 24 * 60 * 60 * 1000;
const cookieOptions = () => ({
    httpOnly: true, secure: config().production, sameSite: 'lax', path: '/api'
});
const ok = (res, data) => res.status(200).json(new ApiResponse(200, data));

function cookieToken(req) {
    const token = req.cookies?.[guestCartCookie];
    return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? token : null;
}

function findCart(token) {
    if (!token) return null;
    return GuestCart.findOne({ tokenHash: hashSecret(token), expiresAt: { $gt: new Date() } }).lean();
}

function setCookie(res, token) {
    res.cookie(guestCartCookie, token, { ...cookieOptions(), maxAge: lifetimeMs });
}

function clearGuestCartCookie(res) {
    res.clearCookie(guestCartCookie, cookieOptions());
}

// Compare-and-swap on the cart revision. A competing write re-reads the cart
// and reapplies its rules. A missing, expired or forged cookie starts a new
// cart under a fresh token.
async function write(req, res, event, edit) {
    for (let attempt = 0; attempt < 8; attempt++) {
        let token = cookieToken(req);
        const cart = await findCart(token);
        const items = await edit(cart?.items.map(item => ({ ...item })) ?? []);
        const expiresAt = new Date(Date.now() + lifetimeMs);
        let saved;
        if (cart) {
            saved = await GuestCart.findOneAndUpdate({ _id: cart._id, revision: cart.revision },
                { $set: { items, expiresAt }, $inc: { revision: 1 } }, { new: true, runValidators: true }).lean();
        } else if (items.length) {
            token = randomSecret();
            saved = (await GuestCart.create({ tokenHash: hashSecret(token), items, expiresAt })).toObject();
        } else {
            return [];
        }
        if (saved) {
            setCookie(res, token);
            log('debug', event, { lineCount: saved.items.length });
            return saved.items;
        }
    }
    log('warn', 'guest_cart.write_conflict');
    throw new ApiError(409, 'Cart changed concurrently. Retry the request');
}

export const getGuestCart = asyncHandler(async (req, res) => {
    const cart = await findCart(cookieToken(req));
    return ok(res, await cartView(cart?.items ?? []));
});

export const setGuestCartItem = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const quantity = cartQuantity(body(req, ['quantity']).quantity);
    const items = await write(req, res, 'guest_cart.quantity_set', async lines => {
        const index = lines.findIndex(item => item.slug === slug);
        if (index === -1 || quantity > lines[index].quantity) {
            await requireCartLine(slug, quantity, 'guest_cart.quantity_rejected');
        }
        if (index === -1) {
            if (lines.length >= guestCartMaxLines) {
                const message = `A cart can hold at most ${guestCartMaxLines} products`;
                throw new ApiError(409, message, [{ field: 'slug', message, code: 'cart_full' }]);
            }
            lines.push({ slug, quantity });
        } else {
            lines[index].quantity = quantity;
        }
        return lines;
    });
    return ok(res, await cartView(items));
});

export const removeGuestCartItem = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const items = await write(req, res, 'guest_cart.item_removed', lines => lines.filter(item => item.slug !== slug));
    return ok(res, await cartView(items));
});

// Adds each purchasable guest line to the account cart, capped at 99 and at
// current stock, and never lowers a quantity the account already holds.
function mergeLines(account, guest, products) {
    const merged = account.map(item => ({ slug: item.slug, quantity: item.quantity }));
    let added = 0, dropped = 0;
    for (const { slug, quantity } of guest) {
        const product = products.get(slug);
        if (cartBlock(product, productSummary(slug, product), 1)) {
            dropped++;
            continue;
        }
        const cap = Math.min(maxLineQuantity, Math.floor(product.stock));
        const existing = merged.find(item => item.slug === slug);
        if (existing) {
            const next = Math.max(existing.quantity, Math.min(existing.quantity + quantity, cap));
            if (next !== existing.quantity) added++;
            existing.quantity = next;
        } else {
            merged.push({ slug, quantity: Math.min(quantity, cap) });
            added++;
        }
    }
    return { merged, added, dropped };
}

// Called after a customer signs in or registers. A failure never blocks the
// sign-in; the guest cart is left in place to retry on the next sign-in.
export async function mergeGuestCart(req, res, user) {
    const token = cookieToken(req);
    if (!token || user.isAdmin === true) return;
    try {
        const guest = await findCart(token);
        if (!guest) return clearGuestCartCookie(res);
        let result;
        for (let attempt = 0; attempt < 8 && !result; attempt++) {
            const account = await User.findOne({ _id: user._id, isAdmin: { $ne: true } })
                .select('+cart +customerRevision').lean();
            if (!account) return;
            const cart = account.cart ?? [];
            const products = await productIndex([...new Set([...cart, ...guest.items].map(item => item.slug))]);
            const merge = mergeLines(cart, guest.items, products);
            if (!merge.added) {
                result = merge;
                break;
            }
            const saved = await User.updateOne({
                _id: account._id, isAdmin: { $ne: true },
                customerRevision: account.customerRevision ?? { $exists: false }
            }, { $set: { cart: merge.merged }, $inc: { customerRevision: 1 } }, { runValidators: true });
            if (saved.modifiedCount) result = merge;
        }
        if (!result) {
            log('warn', 'guest_cart.merge_conflict');
            return;
        }
        await GuestCart.deleteOne({ _id: guest._id });
        clearGuestCartCookie(res);
        log('debug', 'guest_cart.merged', { guestLines: guest.items.length, addedLines: result.added, droppedLines: result.dropped });
    } catch (error) {
        log('warn', 'guest_cart.merge_failed', { kind: errorKind(error) });
    }
}

function pincodeInput(value) {
    if (!isIndianPincode(value)) invalid('pincode', 'Use a six-digit Indian PIN');
    return value;
}

// Prices the guest cart for a destination PIN so a guest sees totals before
// signing in. Checkout itself needs an account; the cart merges at sign-in.
export const quoteGuestCart = asyncHandler(async (req, res) => {
    const input = body(req, ['pincode', 'couponCode'], ['pincode']);
    const pincode = pincodeInput(input.pincode);
    const code = couponCodeInput(input.couponCode);
    const cart = await findCart(cookieToken(req));
    const { quote } = await quoteLines(cart?.items ?? [], pincode, { adjust: code ? couponAdjuster(code) : null });
    return ok(res, quote);
});

export const checkServiceability = asyncHandler(async (req, res) => {
    const { pincode } = queryKeys(req.query, ['pincode']);
    return ok(res, { pincode: pincodeInput(pincode), ...serviceability(pincode) });
});
