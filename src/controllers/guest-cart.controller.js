import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { cartQuantity, cartView } from '../services/cart/cart-lines.js';
import {
    findGuestCart, guestCartLifetimeMs, guestCartQuote, mergeGuestCartInto, removeGuestCartLine, setGuestCartQuantity
} from '../services/cart/guest-cart.service.js';
import { productSlug } from '../utils/customer-validation.js';
import { body, invalid, queryKeys } from '../utils/request-validation.js';
import { serviceability } from '../services/shipping/shipping.service.js';
import { couponCodeInput } from './user_controllers/customer-collections.controller.js';
import { isIndianPincode } from '../utils/customer-validation.js';
import { config } from '../config.js';

const guestCartCookie = 'manly_guest_cart';
const cookieOptions = () => ({
    httpOnly: true, secure: config().production, sameSite: 'lax', path: '/api'
});
const ok = (res, data) => res.status(200).json(new ApiResponse(200, data));

function cookieToken(req) {
    const token = req.cookies?.[guestCartCookie];
    return typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? token : null;
}

function clearGuestCartCookie(res) {
    res.clearCookie(guestCartCookie, cookieOptions());
}

// Sets the cookie for a saved cart and answers with the priced lines.
async function respondWithCart(res, { token, items }) {
    if (token) res.cookie(guestCartCookie, token, { ...cookieOptions(), maxAge: guestCartLifetimeMs });
    return ok(res, await cartView(items));
}

export const getGuestCart = asyncHandler(async (req, res) => {
    const cart = await findGuestCart(cookieToken(req));
    return ok(res, await cartView(cart?.items ?? []));
});

export const setGuestCartItem = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const quantity = cartQuantity(body(req, ['quantity']).quantity);
    return respondWithCart(res, await setGuestCartQuantity(cookieToken(req), slug, quantity));
});

export const removeGuestCartItem = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    return respondWithCart(res, await removeGuestCartLine(cookieToken(req), slug));
});

// Called after a customer signs in or registers; never blocks the sign-in.
export async function mergeGuestCart(req, res, user) {
    const token = cookieToken(req);
    if (!token || user.isAdmin === true) return;
    if (await mergeGuestCartInto(token, user)) clearGuestCartCookie(res);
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
    return ok(res, await guestCartQuote(cookieToken(req), pincode, code));
});

export const checkServiceability = asyncHandler(async (req, res) => {
    const { pincode } = queryKeys(req.query, ['pincode']);
    const checked = pincodeInput(pincode);
    return ok(res, { pincode: checked, ...await serviceability(checked) });
});
