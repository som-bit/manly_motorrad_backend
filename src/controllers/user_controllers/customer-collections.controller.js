import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { Product } from '../../models/product.models.js';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { addressKeys, addressValues, isIndianPincode, productSlug, requiredAddressKeys } from '../../utils/customer-validation.js';
import { inrPricePaise } from '../../utils/shelf-inventory.js';
import { body, invalid } from '../../utils/request-validation.js';
import { log } from '../../utils/logger.js';

const published = { publicationState: 'published' };
const productFields = 'slug stock publicCatalog.name publicCatalog.media.url publicCatalog.price publicCatalog.availability';
const addressProjection = '+savedAddresses +defaultAddressId';
const ok = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));

async function customer(req, projection, session = null) {
    const user = await User.findOne({ _id: req.user._id, isAdmin: { $ne: true } })
        .select(projection).session(session).lean();
    if (!user) throw new ApiError(401, 'Authentication required');
    return user;
}

// Compare and replace the collection on its owning document. A competing write
// must re-read the collection and reapply its rules before it can commit.
async function change(req, projection, event, update) {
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

function productSummary(slug, product) {
    const catalog = product?.publicCatalog;
    const pricePaise = inrPricePaise(catalog?.price);
    return {
        slug,
        name: catalog?.name ?? null,
        imageUrl: catalog?.media?.[0]?.url ?? null,
        availability: catalog?.availability ?? null,
        pricePaise,
        currency: pricePaise === null ? null : 'INR'
    };
}

async function productIndex(slugs, session = null, fields = productFields) {
    if (!slugs.length) return new Map();
    const products = await Product.find({ ...published, slug: { $in: slugs } }).select(fields).session(session).lean();
    return new Map(products.map(product => [product.slug, product]));
}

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

export const addToWishlist = wishlistMutation(true);
export const removeFromWishlist = wishlistMutation(false);

function cartBlock(product, summary, quantity) {
    if (!product) return { reason: 'product_unavailable', message: 'Product not found' };
    if (summary.availability !== 'in_stock') {
        return { reason: 'not_in_stock', message: 'Product is not in stock' };
    }
    if (summary.pricePaise === null || !Number.isSafeInteger(summary.pricePaise * quantity)) return { reason: 'price_unavailable', message: 'INR price is unavailable' };
    if (!Number.isFinite(product.stock) || quantity > Math.floor(product.stock)) {
        return { reason: 'insufficient_stock', message: 'Requested quantity exceeds available stock' };
    }
    return null;
}

function cartItems(cart, products) {
    return cart.map(({ slug, quantity }) => {
        const storedProduct = products.get(slug);
        const product = productSummary(slug, storedProduct);
        const block = cartBlock(storedProduct, product, quantity);
        return {
            product, quantity,
            status: block ? 'unavailable' : 'available',
            reason: block?.reason ?? null,
            lineTotalPaise: block ? null : product.pricePaise * quantity
        };
    });
}

async function cartData(user) {
    const cart = user.cart ?? [];
    const items = cartItems(cart, await productIndex(cart.map(item => item.slug)));
    return { items, subtotalPaise: items.reduce((sum, item) => sum + (item.lineTotalPaise ?? 0), 0), currency: 'INR' };
}

export const getCart = asyncHandler(async (req, res) =>
    ok(res, await cartData(await customer(req, '+cart'))));

function checkoutConfig() {
    const configured = (process.env.CHECKOUT_SERVICEABLE_PINCODES ?? '').trim();
    const allIndia = configured.toUpperCase() === 'ALL_INDIA';
    const pincodes = configured.split(',').map(pin => pin.trim());
    const serviceablePincodesValid = allIndia || pincodes.every(isIndianPincode);
    const flatShipping = (process.env.CHECKOUT_FLAT_SHIPPING_PAISE ?? '').trim();
    const shippingPaise = Number(flatShipping);
    const flatShippingPaiseValid = /^(?:0|[1-9][0-9]*)$/.test(flatShipping) && Number.isSafeInteger(shippingPaise);
    const priceModeValid = process.env.CHECKOUT_PRICE_MODE === 'final_inr';
    log('debug', 'checkout.quote_config_checked', { serviceablePincodesValid, flatShippingPaiseValid, priceModeValid });
    return { allIndia, pincodes, shippingPaise, shippingValid: serviceablePincodesValid && flatShippingPaiseValid, priceModeValid };
}

export async function evaluateCheckout(req, addressId, session = null) {
    const started = performance.now();
    const user = await customer(req, '+savedAddresses +cart +customerRevision', session);
    const cart = user.cart ?? [];
    const itemCount = cart.length;
    log('debug', 'checkout.quote_started', { itemCount });
    const addressKey = addressId.toLowerCase();
    const address = (user.savedAddresses ?? []).find(entry => String(entry._id).toLowerCase() === addressKey);
    if (!address) {
        log('debug', 'checkout.quote_rejected', { reason: 'address_not_found' });
        throw new ApiError(404, 'Address not found');
    }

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

    function complete(reason, shippingPaise = null, totalPaise = null) {
        const status = reason === null ? 'quoted' : 'unavailable';
        log('debug', 'checkout.quote_completed', {
            outcome: status, reason, itemCount, availableItemCount, unavailableItemCount,
            subtotalPaise, shippingPaise, totalPaise, durationMs: Math.round(performance.now() - started)
        });
        return {
            quote: { status, reason, currency: 'INR', subtotalPaise, shippingPaise, totalPaise },
            address, cartRevision: user.customerRevision ?? null, products, items, insufficientStock
        };
    }

    if (!itemCount) return complete('empty_cart');
    if (unavailableItemCount || !subtotalValid) return complete('cart_unavailable');
    const { allIndia, pincodes, shippingValid, shippingPaise, priceModeValid } = checkoutConfig();
    if (!shippingValid) return complete('shipping_not_configured');
    if (!priceModeValid) return complete('pricing_not_configured');
    if (!isIndianPincode(address.pincode) || (!allIndia && !pincodes.includes(address.pincode))) {
        return complete('destination_not_serviceable');
    }
    const totalPaise = subtotalPaise + shippingPaise;
    if (!Number.isSafeInteger(totalPaise)) return complete('pricing_not_configured');
    return complete(null, shippingPaise, totalPaise);
}

export const quoteCheckout = asyncHandler(async (req, res) => {
    const { addressId } = body(req, ['addressId']);
    if (typeof addressId !== 'string' || !/^[0-9a-f]{24}$/i.test(addressId)) {
        log('debug', 'checkout.quote_rejected', { reason: 'invalid_address_id' });
        invalid('addressId', 'Must be an address ID');
    }
    const { quote } = await evaluateCheckout(req, addressId);
    return ok(res, quote);
});

export const setCartItem = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    const { quantity } = body(req, ['quantity']);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) invalid('quantity', 'Use a whole number from 1 to 99');
    const user = await change(req, '+cart', 'customer.cart_quantity_set', async account => {
        const cart = account.cart ?? [];
        const index = cart.findIndex(item => item.slug === slug);
        if (index === -1 || quantity > cart[index].quantity) {
            const product = await Product.findOne({ ...published, slug }).select(productFields).lean();
            const block = cartBlock(product, productSummary(slug, product), quantity);
            if (block) {
                log('info', 'customer.cart_quantity_rejected', { reason: block.reason });
                throw new ApiError(product ? 409 : 404, block.message, [{ field: product ? 'quantity' : 'slug', message: block.message, code: block.reason }]);
            }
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
