import mongoose from 'mongoose';
import { Product } from '../../models/product.models.js';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cartView, maxLineQuantity, published, requireCartLine } from '../cart/cart-lines.js';
import { log } from '../../utils/logger.js';

// The signed-in customer's account document with the given projection.
export async function customer(userId, projection, session = null) {
    const user = await User.findOne({ _id: userId, isAdmin: { $ne: true } })
        .select(projection).session(session).lean();
    if (!user) throw new ApiError(401, 'Authentication required');
    return user;
}

// Compare and replace the collection on its owning document. A competing write
// must re-read the collection and reapply its rules before it can commit.
async function changeCustomer(userId, projection, event, update) {
    for (let attempt = 0; attempt < 8; attempt++) {
        const user = await customer(userId, projection + ' +customerRevision');
        const edits = await update(user);
        const saved = await User.findOneAndUpdate({
            _id: user._id, isAdmin: { $ne: true },
            customerRevision: user.customerRevision ?? { $exists: false }
        }, { $set: edits, $inc: { customerRevision: 1 } }, { returnDocument: 'after', runValidators: true })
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
export async function moveWishlistItemToCart(userId, slug, quantity) {
    const saved = await changeCustomer(userId, '+wishlist +cart', 'customer.wishlist_moved_to_cart', async account => {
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

const addressProjection = '+savedAddresses +defaultAddressId';

// The first saved address becomes the default.
export function addAddress(userId, values) {
    const _id = new mongoose.Types.ObjectId();
    return changeCustomer(userId, addressProjection, 'customer.address_created', user => ({
        savedAddresses: [...(user.savedAddresses ?? []), { ...values, _id }],
        defaultAddressId: user.defaultAddressId ?? _id
    }));
}

function changeAddress(userId, addressId, event, update) {
    return changeCustomer(userId, addressProjection, event, user => {
        const addresses = user.savedAddresses ?? [];
        const index = addresses.findIndex(address => String(address._id) === addressId.toLowerCase());
        if (index === -1) throw new ApiError(404, 'Address not found');
        return update(addresses, index, user.defaultAddressId);
    });
}

// readValues() returns the validated changes. It runs once the address is
// found, so an unknown address answers 404 before any body error.
export function updateAddress(userId, addressId, readValues) {
    return changeAddress(userId, addressId, 'customer.address_updated', (addresses, index) => {
        addresses[index] = { ...addresses[index], ...readValues() };
        return { savedAddresses: addresses };
    });
}

// Deleting the default address makes the first remaining one the default.
export function deleteAddress(userId, addressId) {
    return changeAddress(userId, addressId, 'customer.address_deleted', (addresses, index, defaultId) => {
        const [removed] = addresses.splice(index, 1);
        return {
            savedAddresses: addresses,
            defaultAddressId: String(removed._id) === String(defaultId) ? addresses[0]?._id ?? null : defaultId
        };
    });
}

export function setDefaultAddress(userId, addressId) {
    return changeAddress(userId, addressId, 'customer.address_default_set', (addresses, index) => ({
        defaultAddressId: addresses[index]._id
    }));
}

// Adds a published product to the wishlist (once) or removes it.
export function changeWishlist(userId, slug, add) {
    const event = add ? 'customer.wishlist_added' : 'customer.wishlist_removed';
    return changeCustomer(userId, '+wishlist', event, async account => {
        const items = account.wishlist ?? [];
        if (!add) return { wishlist: items.filter(item => item !== slug) };
        if (items.includes(slug)) return { wishlist: items };
        if (!await Product.exists({ ...published, slug })) {
            log('info', 'customer.wishlist_add_rejected', { reason: 'product_unavailable' });
            throw new ApiError(404, 'Product not found');
        }
        return { wishlist: [...items, slug] };
    });
}

// Sets a cart line's quantity; a new line or a larger quantity must be
// purchasable now.
export function setCartQuantity(userId, slug, quantity) {
    return changeCustomer(userId, '+cart', 'customer.cart_quantity_set', async account => {
        const cart = account.cart ?? [];
        const index = cart.findIndex(item => item.slug === slug);
        if (index === -1 || quantity > cart[index].quantity) {
            await requireCartLine(slug, quantity, 'customer.cart_quantity_rejected');
        }
        if (index === -1) cart.push({ slug, quantity });
        else cart[index].quantity = quantity;
        return { cart };
    });
}

export function removeCartLine(userId, slug) {
    return changeCustomer(userId, '+cart', 'customer.cart_item_removed', account => ({
        cart: (account.cart ?? []).filter(item => item.slug !== slug)
    }));
}
