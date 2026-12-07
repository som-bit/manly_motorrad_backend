import { arrayOf, nullable, object, op, pathParam, queryParam, ref, slug } from '../helpers.js';

const pincode = { type: 'string', pattern: '^[1-9][0-9]{5}$' };
const buyNow = nullable({
    ...object({ slug, quantity: { type: 'integer', minimum: 1, maximum: 99 } }),
    description: 'Buy one product directly. The cart is neither priced nor cleared.'
});

export default {
    schemas: {
        AppliedCoupon: object({
            code: { type: 'string' }, kind: { type: 'string', enum: ['percent', 'fixed'] },
            value: { type: 'integer', description: 'Percent (1-100) or paise' }, description: nullable({ type: 'string' })
        }),
        Serviceability: object({
            pincode, serviceable: { type: 'boolean' },
            reason: nullable({ type: 'string', enum: ['shipping_not_configured', 'destination_not_serviceable', null] }),
            shippingPaise: nullable({ type: 'integer', minimum: 0 })
        })
    },
    paths: {
        '/api/users/me/wishlist/{slug}/move-to-cart': {
            post: op({
                tag: 'Customer', summary: 'Move a wishlist product into the cart', auth: 'customer', write: true,
                description: 'Adds quantity (default 1, total capped at 99) to the cart line and removes the product from the wishlist in one write. The body is optional. 404 when the product is not in the wishlist; 409 with the cart rejection code when it cannot be bought now, leaving both lists unchanged.',
                params: [pathParam('slug', slug)],
                data: object({ cart: ref('Cart'), wishlist: object({ items: arrayOf(ref('SavedProduct')) }) }),
                errors: [[409, 'errors[0].code is product_unavailable, not_in_stock, price_unavailable or insufficient_stock'], 413, 415]
            })
        },
        '/api/cart/quote': {
            post: op({
                tag: 'Store', summary: 'Price the guest cart for a PIN', write: true,
                description: 'No session needed. Prices the manly_guest_cart for a destination PIN so guests see shipping and totals before signing in. Checkout itself needs an account; the guest cart merges at sign-in. Rate limited.',
                body: object({ pincode }), data: ref('CheckoutQuote'), errors: [429]
            })
        },
        '/api/checkout/serviceability': {
            get: op({
                tag: 'Store', summary: 'Check whether checkout ships to a PIN',
                params: [{ ...queryParam('pincode', pincode), required: true }], data: ref('Serviceability'), errors: [429]
            })
        }
    },
    patch(spec) {
        const schemas = spec.components.schemas;
        const quote = schemas.CheckoutQuote;
        quote.properties.discountPaise = { type: 'integer', minimum: 0, description: 'Coupon discount on the subtotal; 0 without one.' };
        quote.properties.coupon = nullable({ ...ref('AppliedCoupon') });
        for (const key of ['discountPaise', 'coupon']) if (!quote.required.includes(key)) quote.required.push(key);
        quote.description = 'totalPaise = subtotalPaise - discountPaise + shippingPaise.';
        schemas.CheckoutQuoteInput.properties.buyNow = buyNow;
        schemas.CheckoutPaymentInput.properties.buyNow = { ...buyNow, description: 'Must match the quote. A Buy Now order never clears the cart.' };
    }
};
