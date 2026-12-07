import { User } from '../models/user.model.js';
import { ApiError } from '../utils/api_error.js';
import { cartView, maxLineQuantity, requireCartLine } from '../utils/cart-lines.js';
import { log } from '../utils/logger.js';

// The signed-in customer's account document with the given projection.
export async function customer(req, projection, session = null) {
    const user = await User.findOne({ _id: req.user._id, isAdmin: { $ne: true } })
        .select(projection).session(session).lean();
    if (!user) throw new ApiError(401, 'Authentication required');
    return user;
}

// Compare and replace the collection on its owning document. A competing write
// must re-read the collection and reapply its rules before it can commit.
export async function changeCustomer(req, projection, event, update) {
    for (let attempt = 0; attempt < 8; attempt++) {
        const user = await customer(req, projection + ' +customerRevision');
        const edits = await update(user);
        const saved = await User.findOneAndUpdate({
            _id: user._id, isAdmin: { $ne: true },
            customerRevision: user.customerRevision ?? { $exists: false }
        }, { $set: edits, $inc: { customerRevision: 1 } }, { new: true, runValidators: true })
            .select(projection).lean();
        if (saved) {
            log('info', event);
            return saved;
        }
    }
    log('warn', 'customer.write_conflict', { operation: event });
    throw new ApiError(409, 'Account changed concurrently. Retry the request');
}

// Moves a wishlist product into the cart in one account write. The cart line
// grows by quantity (capped at 99) and must be purchasable now.
export async function moveWishlistItemToCart(req, slug, quantity) {
    const saved = await changeCustomer(req, '+wishlist +cart', 'customer.wishlist_moved_to_cart', async account => {
        const wishlist = account.wishlist ?? [];
        if (!wishlist.includes(slug)) throw new ApiError(404, 'Product is not in the wishlist');
        const cart = (account.cart ?? []).map(line => ({ ...line }));
        const line = cart.find(entry => entry.slug === slug);
        const next = Math.min(maxLineQuantity, (line?.quantity ?? 0) + quantity);
        await requireCartLine(slug, next, 'customer.cart_quantity_rejected');
        if (line) line.quantity = next;
        else cart.push({ slug, quantity: next });
        return { cart, wishlist: wishlist.filter(entry => entry !== slug) };
    });
    return { cart: await cartView(saved.cart ?? []), wishlistSlugs: saved.wishlist ?? [] };
}
