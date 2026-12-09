import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { addressKeys, addressValues, productSlug, requiredAddressKeys } from '../../utils/customer-validation.js';
import { evaluateCheckout } from '../../services/checkout/checkout-quote.service.js';
import { couponAdjuster, normalizeCouponCode } from '../../services/owner/coupon.service.js';
import {
    addAddress, changeWishlist, customer, deleteAddress as removeAddress, moveWishlistItemToCart, removeCartLine,
    setCartQuantity, setDefaultAddress as makeDefaultAddress, updateAddress as changeAddress
} from '../../services/accounts/customer-account.service.js';
import { cartQuantity, cartView, productIndex, productSummary } from '../../services/cart/cart-lines.js';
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
    ok(res, addressList(await customer(req.user._id, addressProjection))));

export const createAddress = asyncHandler(async (req, res) => {
    const values = addressValues(body(req, addressKeys, requiredAddressKeys));
    return ok(res, addressList(await addAddress(req.user._id, values)), 201);
});

function addressIdParam(req) {
    const { addressId } = req.params;
    if (!/^[0-9a-f]{24}$/i.test(addressId)) invalid('addressId', 'Must be an address ID');
    return addressId;
}

export const updateAddress = asyncHandler(async (req, res) => {
    const saved = await changeAddress(req.user._id, addressIdParam(req), () => {
        const values = addressValues(body(req, addressKeys));
        if (!Object.keys(values).length) invalid('body', 'At least one address field is required');
        return values;
    });
    return ok(res, addressList(saved));
});

export const deleteAddress = asyncHandler(async (req, res) =>
    ok(res, addressList(await removeAddress(req.user._id, addressIdParam(req)))));

export const setDefaultAddress = asyncHandler(async (req, res) =>
    ok(res, addressList(await makeDefaultAddress(req.user._id, addressIdParam(req)))));

async function wishlistData(user) {
    const slugs = user.wishlist ?? [];
    const products = await productIndex(slugs);
    return { items: slugs.map(slug => productSummary(slug, products.get(slug))) };
}

export const getWishlist = asyncHandler(async (req, res) =>
    ok(res, await wishlistData(await customer(req.user._id, '+wishlist'))));

function wishlistMutation(add) {
    return asyncHandler(async (req, res) =>
        ok(res, await wishlistData(await changeWishlist(req.user._id, productSlug(req.params.slug), add))));
}

export const moveWishlistToCart = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const hasBody = Number(req.get('Content-Length') ?? 0) > 0 || Boolean(req.get('Transfer-Encoding'));
    if (hasBody && !req.is('application/json')) throw new ApiError(415, 'Content-Type must be application/json');
    const input = hasBody ? body(req, ['quantity']) : {};
    const quantity = input.quantity === undefined ? 1 : cartQuantity(input.quantity);
    const { cart, wishlistSlugs } = await moveWishlistItemToCart(req.user._id, slug, quantity);
    const products = await productIndex(wishlistSlugs);
    return ok(res, { cart, wishlist: { items: wishlistSlugs.map(item => productSummary(item, products.get(item))) } });
});

export const addToWishlist = wishlistMutation(true);
export const removeFromWishlist = wishlistMutation(false);

const cartData = user => cartView(user.cart ?? []);

export const getCart = asyncHandler(async (req, res) =>
    ok(res, await cartData(await customer(req.user._id, '+cart'))));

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
    const { quote } = await evaluateCheckout(req.user._id, addressId, null, {
        buyNow: buyNowInput(buyNow), adjust: code ? couponAdjuster(code, req.user._id) : null
    });
    return ok(res, quote);
});

export const setCartItem = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const quantity = cartQuantity(body(req, ['quantity']).quantity);
    return ok(res, await cartData(await setCartQuantity(req.user._id, slug, quantity)));
});

export const removeCartItem = asyncHandler(async (req, res) =>
    ok(res, await cartData(await removeCartLine(req.user._id, productSlug(req.params.slug)))));
