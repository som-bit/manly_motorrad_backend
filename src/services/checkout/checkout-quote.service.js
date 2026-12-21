import { performance } from 'node:perf_hooks';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cartItems, productFields, productIndex } from '../cart/cart-lines.js';
import { log } from '../../utils/logger.js';
import { checkoutSettings, priceModes, shippingRules, shipsTo } from '../shipping/shipping.service.js';

async function customer(userId, projection, session = null) {
    const user = await User.findOne({ _id: userId, isAdmin: { $ne: true } })
        .select(projection).session(session).lean();
    if (!user) throw new ApiError(401, 'Authentication required');
    return user;
}

async function checkoutConfig(session) {
    const settings = await checkoutSettings(session);
    const shipping = shippingRules(settings);
    const priceModeValid = priceModes.includes(settings.priceMode);
    log('debug', 'checkout.quote_config_checked', {
        serviceablePincodesValid: shipping.serviceablePincodesValid, flatShippingPaiseValid: shipping.flatShippingPaiseValid, priceModeValid
    });
    return { shipping, priceModeValid };
}

// Prices cart lines for a destination PIN. adjust(subtotalPaise, items) may
// return { discountPaise, coupon } (coupons) or throw. Returns the quote and
// the details checkout needs to reserve stock.
export async function quoteLines(cart, pincode, { session = null, adjust = null } = {}) {
    const started = performance.now();
    const itemCount = cart.length;
    log('debug', 'checkout.quote_started', { itemCount });
    const products = await productIndex(cart.map(item => item.slug), session, productFields + ' +automaticSellout');
    const items = cartItems(cart, products);
    const requestedBySlug = new Map();
    for (const { product, quantity } of items) {
        if (Number.isSafeInteger(quantity) && quantity > 0) {
            requestedBySlug.set(product.slug, (requestedBySlug.get(product.slug) ?? 0) + quantity);
        }
    }
    const insufficientStock = items.some(({ reason, status, product }) => {
        const stored = products.get(product.slug);
        return reason === 'insufficient_stock' ||
            (product.availability === 'out_of_stock' && stored?.automaticSellout === true) ||
            (status === 'available' && requestedBySlug.get(product.slug) > stored.stock);
    });
    const availableItems = items.filter(({ status, product, quantity, lineTotalPaise }) =>
        status === 'available' && Number.isSafeInteger(quantity) && quantity > 0 &&
        Number.isSafeInteger(lineTotalPaise) && lineTotalPaise >= 0 &&
        typeof product.name === 'string' && product.name.trim()
    );
    const stockedItems = availableItems.filter(({ product }) => {
        const requested = requestedBySlug.get(product.slug);
        const { stock } = products.get(product.slug);
        return Number.isSafeInteger(requested) && requested <= stock && stock <= Number.MAX_SAFE_INTEGER;
    });
    const availableItemCount = stockedItems.length;
    const unavailableItemCount = itemCount - availableItemCount;
    let subtotal = 0;
    for (const item of stockedItems) {
        subtotal += item.lineTotalPaise;
        if (!Number.isSafeInteger(subtotal)) break;
    }
    const subtotalValid = Number.isSafeInteger(subtotal);
    const subtotalPaise = subtotalValid ? subtotal : 0;
    let discount = { discountPaise: 0, coupon: null };

    function complete(reason, shippingPaise = null, totalPaise = null) {
        const status = reason === null ? 'quoted' : 'unavailable';
        log('debug', 'checkout.quote_completed', {
            outcome: status, reason, itemCount, availableItemCount, unavailableItemCount,
            subtotalPaise, shippingPaise, totalPaise, durationMs: Math.round(performance.now() - started)
        });
        return {
            quote: {
                status, reason, currency: 'INR', subtotalPaise, discountPaise: discount.discountPaise,
                shippingPaise, totalPaise, coupon: discount.coupon
            },
            products, items, insufficientStock
        };
    }

    if (!itemCount) return complete('empty_cart');
    if (unavailableItemCount || !subtotalValid) return complete('cart_unavailable');
    const { shipping, priceModeValid } = await checkoutConfig(session);
    const { shippingPaise } = shipping;
    if (!shipping.valid) return complete('shipping_not_configured');
    if (!priceModeValid) return complete('pricing_not_configured');
    if (!shipsTo(shipping, pincode)) return complete('destination_not_serviceable');
    if (adjust) discount = await adjust(subtotalPaise, stockedItems, session);
    const totalPaise = subtotalPaise - discount.discountPaise + shippingPaise;
    if (!Number.isSafeInteger(totalPaise) || totalPaise < 0) return complete('pricing_not_configured');
    return complete(null, shippingPaise, totalPaise);
}

// options.buyNow: { slug, quantity } prices that one line instead of the cart.
export async function evaluateCheckout(userId, addressId, session = null, { buyNow = null, adjust = null } = {}) {
    const user = await customer(userId, '+savedAddresses +cart +customerRevision', session);
    const addressKey = addressId.toLowerCase();
    const address = (user.savedAddresses ?? []).find(entry => String(entry._id).toLowerCase() === addressKey);
    if (!address) {
        log('debug', 'checkout.quote_rejected', { reason: 'address_not_found' });
        throw new ApiError(404, 'Address not found');
    }
    const lines = buyNow ? [buyNow] : user.cart ?? [];
    const result = await quoteLines(lines, address.pincode, { session, adjust });
    return { ...result, address, cartRevision: buyNow ? null : user.customerRevision ?? null };
}
