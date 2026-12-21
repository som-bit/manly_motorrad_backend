import { GuestCart, guestCartMaxLines } from '../../models/guest-cart.model.js';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { hashSecret, randomSecret } from '../../utils/auth-session.js';
import { errorKind, log } from '../../utils/logger.js';
import { quoteLines } from '../checkout/checkout-quote.service.js';
import { couponAdjuster } from '../owner/coupon.service.js';
import { cartBlock, maxLineQuantity, productIndex, productSummary, requireCartLine } from './cart-lines.js';

// A guest cart lives for 30 days from its last change and is found by the
// hash of the token in the guest's cookie; the controller owns the cookie.
export const guestCartLifetimeMs = 30 * 24 * 60 * 60 * 1000;

export function findGuestCart(token) {
    if (!token) return null;
    return GuestCart.findOne({ tokenHash: hashSecret(token), expiresAt: { $gt: new Date() } }).lean();
}

// Compare-and-swap on the cart revision. A competing write re-reads the cart
// and reapplies its rules. A missing, expired or forged token starts a new
// cart under a fresh token. Returns { token, items }: token is the one to set
// in the cookie, or null when nothing was saved (an empty new cart).
async function write(token, event, edit) {
    for (let attempt = 0; attempt < 8; attempt++) {
        let current = token;
        const cart = await findGuestCart(current);
        const items = await edit(cart?.items.map(item => ({ ...item })) ?? []);
        const expiresAt = new Date(Date.now() + guestCartLifetimeMs);
        let saved;
        if (cart) {
            saved = await GuestCart.findOneAndUpdate({ _id: cart._id, revision: cart.revision },
                { $set: { items, expiresAt }, $inc: { revision: 1 } }, { returnDocument: 'after', runValidators: true }).lean();
        } else if (items.length) {
            current = randomSecret();
            saved = (await GuestCart.create({ tokenHash: hashSecret(current), items, expiresAt })).toObject();
        } else {
            return { token: null, items: [] };
        }
        if (saved) {
            log('debug', event, { lineCount: saved.items.length });
            return { token: current, items: saved.items };
        }
    }
    log('warn', 'guest_cart.write_conflict');
    throw new ApiError(409, 'Cart changed concurrently. Retry the request');
}

export function setGuestCartQuantity(token, slug, quantity) {
    return write(token, 'guest_cart.quantity_set', async lines => {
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
}

export function removeGuestCartLine(token, slug) {
    return write(token, 'guest_cart.item_removed', lines => lines.filter(item => item.slug !== slug));
}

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
// Returns true when the guest cookie should be cleared.
export async function mergeGuestCartInto(token, user) {
    try {
        const guest = await findGuestCart(token);
        if (!guest) return true;
        let result;
        for (let attempt = 0; attempt < 8 && !result; attempt++) {
            const account = await User.findOne({ _id: user._id, isAdmin: { $ne: true } })
                .select('+cart +customerRevision').lean();
            if (!account) return false;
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
            return false;
        }
        await GuestCart.deleteOne({ _id: guest._id });
        log('debug', 'guest_cart.merged', { guestLines: guest.items.length, addedLines: result.added, droppedLines: result.dropped });
        return true;
    } catch (error) {
        log('warn', 'guest_cart.merge_failed', { kind: errorKind(error) });
        return false;
    }
}

// Prices the guest cart for a destination PIN, with an optional coupon code.
export async function guestCartQuote(token, pincode, couponCode) {
    const cart = await findGuestCart(token);
    const { quote } = await quoteLines(cart?.items ?? [], pincode, { adjust: couponCode ? couponAdjuster(couponCode) : null });
    return quote;
}
