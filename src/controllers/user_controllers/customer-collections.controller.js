import mongoose from 'mongoose';
import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { addressKeys, addressValues, productSlug, requiredAddressKeys } from '../../utils/customer-validation.js';
import { evaluateCheckout } from '../../services/checkout-quote.service.js';
import { couponAdjuster, normalizeCouponCode } from '../../services/coupon.service.js';
import { changeCustomer as change, customer, moveWishlistItemToCart } from '../../services/customer-account.service.js';
import { cartQuantity, cartView, productIndex, productSummary, published, requireCartLine } from '../../utils/cart-lines.js';
import { body, invalid } from '../../utils/request-validation.js';
import { log } from '../../utils/logger.js';

const addressProjection = '+savedAddresses +defaultAddressId';
const ok = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));

function addressList(user) {
    return {
        addresses: (user.savedAddresses ?? []).map(address => ({
            ...Object.fromEntries(addressKeys.map(key => [key, address[key] ?? null])),
            id: String(address._id),
            country: 'India',
            isDefault: String(address._id) === String(user.defaultAddressId)
        }))
    };
}

export const listAddresses = asyncHandler(async (req, res) =>
    ok(res, addressList(await customer(req, addressProjection))));

export const createAddress = asyncHandler(async (req, res) => {
    const values = addressValues(body(req, addressKeys, requiredAddressKeys));
    const _id = new mongoose.Types.ObjectId();
    const saved = await change(req, addressProjection, 'customer.address_created', user => ({
        savedAddresses: [...(user.savedAddresses ?? []), { ...values, _id }],
        defaultAddressId: user.defaultAddressId ?? _id
    }));
    return ok(res, addressList(saved), 201);
});

function addressMutation(event, update) {
    return asyncHandler(async (req, res) => {
        const { addressId } = req.params;
        if (!/^[0-9a-f]{24}$/i.test(addressId)) invalid('addressId', 'Must be an address ID');
        const saved = await change(req, addressProjection, event, user => {
            const addresses = user.savedAddresses ?? [];
            const index = addresses.findIndex(address => String(address._id) === addressId.toLowerCase());
            if (index === -1) throw new ApiError(404, 'Address not found');
            return update(req, addresses, index, user.defaultAddressId);
        });
        return ok(res, addressList(saved));
    });
}

export const updateAddress = addressMutation('customer.address_updated', (req, addresses, index) => {
    const values = addressValues(body(req, addressKeys));
    if (!Object.keys(values).length) invalid('body', 'At least one address field is required');
    addresses[index] = { ...addresses[index], ...values };
    return { savedAddresses: addresses };
});

export const deleteAddress = addressMutation('customer.address_deleted', (req, addresses, index, defaultId) => {
    const [removed] = addresses.splice(index, 1);
    return {
        savedAddresses: addresses,
        defaultAddressId: String(removed._id) === String(defaultId) ? addresses[0]?._id ?? null : defaultId
    };
});

export const setDefaultAddress = addressMutation('customer.address_default_set', (req, addresses, index) => ({
    defaultAddressId: addresses[index]._id
}));

async function wishlistData(user) {
    const slugs = user.wishlist ?? [];
    const products = await productIndex(slugs);
    return { items: slugs.map(slug => productSummary(slug, products.get(slug))) };
}

export const getWishlist = asyncHandler(async (req, res) =>
    ok(res, await wishlistData(await customer(req, '+wishlist'))));

function wishlistMutation(add) {
    return asyncHandler(async (req, res) => {
        const slug = productSlug(req.params.slug);
        const event = add ? 'customer.wishlist_added' : 'customer.wishlist_removed';
        const user = await change(req, '+wishlist', event, async account => {
            const items = account.wishlist ?? [];
            if (!add) return { wishlist: items.filter(item => item !== slug) };
            if (items.includes(slug)) return { wishlist: items };
            if (!await Product.exists({ ...published, slug })) {
                log('info', 'customer.wishlist_add_rejected', { reason: 'product_unavailable' });
                throw new ApiError(404, 'Product not found');
            }
            return { wishlist: [...items, slug] };
        });
        return ok(res, await wishlistData(user));
    });
}

export const moveWishlistToCart = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const hasBody = Number(req.get('Content-Length') ?? 0) > 0 || Boolean(req.get('Transfer-Encoding'));
    if (hasBody && !req.is('application/json')) throw new ApiError(415, 'Content-Type must be application/json');
    const input = hasBody ? body(req, ['quantity']) : {};
    const quantity = input.quantity === undefined ? 1 : cartQuantity(input.quantity);
    const { cart, wishlistSlugs } = await moveWishlistItemToCart(req, slug, quantity);
    const products = await productIndex(wishlistSlugs);
    return ok(res, { cart, wishlist: { items: wishlistSlugs.map(item => productSummary(item, products.get(item))) } });
});

export const addToWishlist = wishlistMutation(true);
export const removeFromWishlist = wishlistMutation(false);

const cartData = user => cartView(user.cart ?? []);

export const getCart = asyncHandler(async (req, res) =>
    ok(res, await cartData(await customer(req, '+cart'))));

// Optional buyNow: { slug, quantity } prices one product instead of the cart.
export function buyNowInput(value) {
    if (value === undefined || value === null) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => key !== 'slug' && key !== 'quantity')) {
        invalid('buyNow', 'Use { slug, quantity }');
    }
    if (typeof value.slug !== 'string') invalid('buyNow.slug', 'Must be a product slug');
    return { slug: productSlug(value.slug), quantity: cartQuantity(value.quantity) };
}

export function couponCodeInput(value) {
    if (value === undefined || value === null) return null;
    const code = normalizeCouponCode(value);
    if (!code) invalid('couponCode', 'Use a coupon code of 3 to 32 letters, digits, hyphens or underscores');
    return code;
}

export const quoteCheckout = asyncHandler(async (req, res) => {
    const { addressId, buyNow, couponCode } = body(req, ['addressId', 'buyNow', 'couponCode']);
    if (typeof addressId !== 'string' || !/^[0-9a-f]{24}$/i.test(addressId)) {
        log('debug', 'checkout.quote_rejected', { reason: 'invalid_address_id' });
        invalid('addressId', 'Must be an address ID');
    }
    const code = couponCodeInput(couponCode);
    const { quote } = await evaluateCheckout(req, addressId, null, {
        buyNow: buyNowInput(buyNow), adjust: code ? couponAdjuster(code, req.user._id) : null
    });
    return ok(res, quote);
});

export const setCartItem = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const quantity = cartQuantity(body(req, ['quantity']).quantity);
    const user = await change(req, '+cart', 'customer.cart_quantity_set', async account => {
        const cart = account.cart ?? [];
        const index = cart.findIndex(item => item.slug === slug);
        if (index === -1 || quantity > cart[index].quantity) {
            await requireCartLine(slug, quantity, 'customer.cart_quantity_rejected');
        }
        if (index === -1) cart.push({ slug, quantity });
        else cart[index].quantity = quantity;
        return { cart };
    });
    return ok(res, await cartData(user));
});

export const removeCartItem = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const user = await change(req, '+cart', 'customer.cart_item_removed', account => ({
        cart: (account.cart ?? []).filter(item => item.slug !== slug)
    }));
    return ok(res, await cartData(user));
});

export { evaluateCheckout };
