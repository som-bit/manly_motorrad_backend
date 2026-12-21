import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { versionedUrl } from '../../utils/image-upload.js';
import { log } from '../../utils/logger.js';
import { invalid } from '../../utils/request-validation.js';
import { inrPricePaise } from '../checkout/shelf-inventory.js';

// Shared by the account cart, the guest cart and checkout so every cart
// prices and blocks lines the same way.
export const published = { publicationState: 'published' };
export const productFields = 'slug stock publicCatalog.name publicCatalog.media.url publicCatalog.media.version publicCatalog.price publicCatalog.availability';
export const maxLineQuantity = 99;

export function productSummary(slug, product) {
    const catalog = product?.publicCatalog;
    const pricePaise = inrPricePaise(catalog?.price);
    return {
        slug,
        name: catalog?.name ?? null,
        imageUrl: versionedUrl(catalog?.media?.[0]),
        availability: catalog?.availability ?? null,
        pricePaise,
        currency: pricePaise === null ? null : 'INR'
    };
}

export async function productIndex(slugs, session = null, fields = productFields) {
    if (!slugs.length) return new Map();
    const products = await Product.find({ ...published, slug: { $in: slugs } }).select(fields).session(session).lean();
    return new Map(products.map(product => [product.slug, product]));
}

export function cartBlock(product, summary, quantity) {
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

export function cartItems(cart, products) {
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

export async function cartView(cart = []) {
    const items = cartItems(cart, await productIndex(cart.map(item => item.slug)));
    return { items, subtotalPaise: items.reduce((sum, item) => sum + (item.lineTotalPaise ?? 0), 0), currency: 'INR' };
}

export function cartQuantity(value) {
    if (!Number.isInteger(value) || value < 1 || value > maxLineQuantity) invalid('quantity', 'Use a whole number from 1 to 99');
    return value;
}

// An add or increase must be purchasable now. A reduction is always allowed.
export async function requireCartLine(slug, quantity, rejectedEvent) {
    const product = await Product.findOne({ ...published, slug }).select(productFields).lean();
    const block = cartBlock(product, productSummary(slug, product), quantity);
    if (!block) return;
    log('info', rejectedEvent, { reason: block.reason });
    throw new ApiError(product ? 409 : 404, block.message, [{ field: product ? 'quantity' : 'slug', message: block.message, code: block.reason }]);
}
