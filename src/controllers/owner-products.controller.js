import { Product } from '../models/product.models.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { canonicalInstagramUrl, instagramUrlError } from '../utils/instagram-url.js';
import { log } from '../utils/logger.js';
import { body, invalid, parseTimestamp, text } from '../utils/request-validation.js';
import { stockProduct, stockProductFields } from '../utils/shelf-inventory.js';
import { findOrCreateCategory, keyFor } from './catalog_controllers/catalog-publish.controller.js';

const publicationStates = ['draft', 'published', 'unpublished', 'archived'];
const availabilities = ['in_stock', 'out_of_stock', 'made_to_order', 'coming_soon'];
const notArchived = { publicationState: { $ne: 'archived' } };
const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));

function conflict(field, code, message) {
    log('debug', 'owner.product_conflict', { code });
    return new ApiError(409, message, [{ field, message, code }]);
}
const archivedConflict = () => conflict('product', 'product_archived', 'Archived products cannot be changed');

function productId(req) {
    const { productId: id } = req.params;
    if (!/^[a-f0-9]{24}$/i.test(id)) invalid('productId', 'Must be a product ID');
    return id;
}

const iso = date => date?.toISOString() ?? null;

export function ownerProduct(product) {
    const catalog = product.publicCatalog ?? {};
    const category = catalog.category;
    const media = catalog.media?.[0];
    return {
        id: String(product._id), slug: product.slug ?? null,
        publicationState: product.publicationState ?? 'draft',
        name: catalog.name ?? product.name ?? null, description: catalog.description ?? null,
        category: category?._id ? { id: String(category._id), name: category.name ?? null } : null,
        model: catalog.fitment?.entries?.[0]?.modelName ?? null,
        availability: catalog.availability ?? null,
        stock: Number.isFinite(product.stock) ? product.stock : 0,
        price: catalog.price ? { amount: catalog.price.amount, currency: catalog.price.currency } : null,
        leadTime: catalog.leadTime ? { minDays: catalog.leadTime.minDays, maxDays: catalog.leadTime.maxDays } : null,
        imageUrl: media?.url ?? null, alt: media?.alt ?? null,
        instagramUrl: catalog.instagramUrl ?? null, instagramCredit: catalog.instagramCredit ?? null,
        instagramEmbedEnabled: catalog.instagramEmbedEnabled === true,
        createdAt: iso(product.createdAt), updatedAt: iso(product.updatedAt)
    };
}

const findProduct = filter => Product.findOne(filter).populate('publicCatalog.category', 'name').lean();

async function requireProduct(id) {
    const product = await findProduct({ _id: id });
    if (!product) throw new ApiError(404, 'Product not found');
    return product;
}

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wholeParam(value, field, max) {
    if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || Number(value) > max) {
        invalid(field, `Must be a whole number from 1 to ${max}`);
    }
    return Number(value);
}

export const listOwnerProducts = asyncHandler(async (req, res) => {
    for (const [key, value] of Object.entries(req.query)) {
        if (!['state', 'q', 'page', 'limit'].includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    const { state, q, page = '1', limit = '20' } = req.query;
    const filter = {};
    if (state !== undefined) {
        if (!publicationStates.includes(state)) invalid('state', 'Invalid publication state');
        filter.publicationState = state === 'draft' ? { $in: ['draft', null] } : state;
    }
    if (q !== undefined) {
        const term = text(q, 'q', 100);
        const pattern = new RegExp(escapeRegex(term), 'i');
        filter.$or = [{ 'publicCatalog.name': pattern }, { name: pattern }, { slug: pattern }];
    }
    const pageNumber = wholeParam(page, 'page', 10_000);
    const pageSize = wholeParam(limit, 'limit', 100);
    const [products, total] = await Promise.all([
        Product.find(filter).populate('publicCatalog.category', 'name').sort({ updatedAt: -1, _id: -1 })
            .skip((pageNumber - 1) * pageSize).limit(pageSize).lean(),
        Product.countDocuments(filter)
    ]);
    log('debug', 'owner.products_listed', { resultCount: products.length, filtered: state !== undefined || q !== undefined });
    return respond(res, {
        products: products.map(ownerProduct),
        pagination: { page: pageNumber, limit: pageSize, total, totalPages: Math.ceil(total / pageSize) }
    });
});

export const getOwnerProduct = asyncHandler(async (req, res) =>
    respond(res, { product: ownerProduct(await requireProduct(productId(req))) }));

const editableFields = ['name', 'category', 'description', 'model', 'availability', 'leadTime', 'alt',
    'instagramUrl', 'instagramCredit', 'instagramEmbedEnabled'];

function optionalText(value, field, max) {
    if (value === null || (typeof value === 'string' && !value.trim())) return null;
    return text(value, field, max);
}

function leadTimeInput(value) {
    if (value === null) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => key !== 'minDays' && key !== 'maxDays')) {
        invalid('leadTime', 'Use { minDays, maxDays } or null');
    }
    const { minDays, maxDays } = value;
    for (const [field, days] of [['leadTime.minDays', minDays], ['leadTime.maxDays', maxDays]]) {
        if (!Number.isInteger(days) || days < 0 || days > 365) invalid(field, 'Use a whole number from 0 to 365');
    }
    if (minDays > maxDays) invalid('leadTime', 'The minimum cannot exceed the maximum');
    return { minDays, maxDays, note: null };
}

// Validates an edit and returns the $set and $unset documents. Every check
// runs before the write, because update validators skip document hooks.
async function editChanges(input, current) {
    const set = {}, unset = {};
    const catalog = current.publicCatalog ?? {};
    if ('name' in input) {
        const name = text(input.name, 'name', 120);
        Object.assign(set, { name, 'publicCatalog.name': name });
    }
    if ('category' in input) {
        const category = await findOrCreateCategory(text(input.category, 'category', 100));
        Object.assign(set, { category: category._id, 'publicCatalog.category': category._id });
    }
    if ('description' in input) {
        const description = optionalText(input.description, 'description', 2000);
        Object.assign(set, { description: description ?? '', 'publicCatalog.description': description });
    }
    if ('model' in input) {
        const modelName = optionalText(input.model, 'model', 100);
        const model = modelName && keyFor(modelName);
        if (modelName && !model) invalid('model', 'Include letters or numbers in the model name');
        Object.assign(set, {
            'publicCatalog.fitment.status': model ? 'known' : 'unknown',
            'publicCatalog.fitment.entries': model ? [{ model, modelName, years: null, variant: null }] : []
        });
    }
    if ('availability' in input) {
        const { availability } = input;
        if (!availabilities.includes(availability)) invalid('availability', 'Select an availability option');
        if (availability === 'in_stock' && !(current.stock > 0)) invalid('availability', 'Update stock above zero before selling from stock');
        // A manual choice replaces any automatic sellout from the stock flow.
        Object.assign(set, { availability: availability === 'in_stock', 'publicCatalog.availability': availability });
        unset.automaticSellout = '';
    }
    if ('leadTime' in input) set['publicCatalog.leadTime'] = leadTimeInput(input.leadTime);
    if ('alt' in input) {
        if (!catalog.media?.length) invalid('alt', 'This product has no photo');
        set['publicCatalog.media.0.alt'] = text(input.alt, 'alt', 150);
    }

    let instagramUrl = catalog.instagramUrl ?? null;
    let instagramCredit = catalog.instagramCredit ?? null;
    let instagramEmbedEnabled = catalog.instagramEmbedEnabled === true;
    if ('instagramUrl' in input) {
        const value = optionalText(input.instagramUrl, 'instagramUrl', 2048);
        instagramUrl = value && canonicalInstagramUrl(value);
        if (value && !instagramUrl) invalid('instagramUrl', instagramUrlError);
        set['publicCatalog.instagramUrl'] = instagramUrl;
    }
    if ('instagramCredit' in input) {
        instagramCredit = optionalText(input.instagramCredit, 'instagramCredit', 80);
        set['publicCatalog.instagramCredit'] = instagramCredit;
    }
    if ('instagramEmbedEnabled' in input) {
        if (typeof input.instagramEmbedEnabled !== 'boolean') invalid('instagramEmbedEnabled', 'Must be a boolean');
        instagramEmbedEnabled = input.instagramEmbedEnabled;
        set['publicCatalog.instagramEmbedEnabled'] = instagramEmbedEnabled;
    }
    if (!instagramUrl) {
        if (instagramCredit) invalid('instagramCredit', 'Instagram credit requires an Instagram URL');
        if (instagramEmbedEnabled) invalid('instagramEmbedEnabled', 'Enabling an Instagram embed requires an Instagram URL');
    }
    return { set, unset };
}

export const updateOwnerProduct = asyncHandler(async (req, res) => {
    const id = productId(req);
    const input = body(req, [...editableFields, 'expectedUpdatedAt']);
    const expected = parseTimestamp(input.expectedUpdatedAt);
    if (!expected) invalid('expectedUpdatedAt', 'Must be the product\'s updatedAt as an ISO timestamp');
    const fields = Object.keys(input).filter(key => key !== 'expectedUpdatedAt');
    if (!fields.length) invalid('body', 'At least one product field is required');

    const current = await requireProduct(id);
    if (current.publicationState === 'archived') throw archivedConflict();
    const changed = () => conflict('expectedUpdatedAt', 'product_changed', 'Product changed');
    if (iso(current.updatedAt) !== expected.toISOString()) throw changed();
    const { set, unset } = await editChanges(input, current);

    const saved = await Product.findOneAndUpdate({ _id: id, updatedAt: current.updatedAt, ...notArchived },
        { $set: set, ...(Object.keys(unset).length && { $unset: unset }) },
        { new: true, runValidators: true }).populate('publicCatalog.category', 'name').lean();
    if (!saved) {
        const latest = await requireProduct(id);
        if (latest.publicationState === 'archived') throw archivedConflict();
        throw changed();
    }
    log('debug', 'owner.product_updated', { fieldCount: fields.length });
    return respond(res, { product: ownerProduct(saved) });
});

export const setOwnerProductPublication = asyncHandler(async (req, res) => {
    const id = productId(req);
    const { state } = body(req, ['state']);
    if (state !== 'published' && state !== 'unpublished') invalid('state', 'Use published or unpublished');
    for (let attempt = 0; attempt < 4; attempt++) {
        const current = await requireProduct(id);
        if (current.publicationState === 'archived') throw archivedConflict();
        if (current.publicationState === state) return respond(res, { product: ownerProduct(current) });
        if (state === 'published' && (!current.slug || !current.publicCatalog?.name)) {
            throw conflict('state', 'not_publishable', 'This product needs a slug and a public name before it can be published');
        }
        const saved = await Product.findOneAndUpdate({ _id: id, publicationState: current.publicationState ?? { $exists: false } },
            { $set: { publicationState: state } }, { new: true }).populate('publicCatalog.category', 'name').lean();
        if (saved) {
            log('debug', 'owner.product_publication_set', { state });
            return respond(res, { product: ownerProduct(saved) });
        }
    }
    throw conflict('state', 'product_changed', 'Product changed');
});

const maxPriceRupees = 9_999_999_999.99;
function rupees(value, field, nullable = false) {
    if (nullable && value === null) return null;
    const paise = typeof value === 'number' ? Math.round(value * 100) : NaN;
    if (!Number.isFinite(value) || value < 0 || value > maxPriceRupees || Math.abs(value * 100 - paise) > 1e-6) {
        invalid(field, `Must be a rupee amount from 0 to ${maxPriceRupees} with at most two decimals${nullable ? ', or null' : ''}`);
    }
    return paise / 100;
}

export const updateOwnerProductPrice = asyncHandler(async (req, res) => {
    const id = productId(req);
    const input = body(req, ['amount', 'expectedAmount']);
    if (!('expectedAmount' in input)) invalid('expectedAmount', 'Required: the current price amount, or null');
    const amount = rupees(input.amount, 'amount');
    const expectedAmount = rupees(input.expectedAmount, 'expectedAmount', true);
    const priceFilter = expectedAmount === null
        ? { 'publicCatalog.price': null }
        : { 'publicCatalog.price.amount': expectedAmount, 'publicCatalog.price.currency': 'INR' };
    // Orders keep the unit price captured at reservation; only new quotes change.
    const saved = await Product.findOneAndUpdate({ _id: id, ...notArchived, ...priceFilter },
        { $set: { price: amount, 'publicCatalog.price': { amount, currency: 'INR' } } },
        { new: true, runValidators: true }).select(stockProductFields).lean();
    if (!saved) {
        const current = await requireProduct(id);
        if (current.publicationState === 'archived') throw archivedConflict();
        throw conflict('expectedAmount', 'price_changed', 'Product price changed');
    }
    log('debug', 'owner.product_price_updated');
    return respond(res, { product: stockProduct(saved) });
});

// Soft delete: orders and reviews keep their product reference, and the
// product leaves the catalogue, carts and checkout immediately.
// Returns the archived product, or null when it does not exist. Repeating it is harmless.
export async function archiveProduct(id) {
    const saved = await Product.findOneAndUpdate({ _id: id }, { $set: { publicationState: 'archived' } }, { new: true })
        .populate('publicCatalog.category', 'name').lean();
    if (saved) log('debug', 'owner.product_archived');
    return saved;
}

export const archiveOwnerProduct = asyncHandler(async (req, res) => {
    const saved = await archiveProduct(productId(req));
    if (!saved) throw new ApiError(404, 'Product not found');
    return respond(res, { product: ownerProduct(saved) });
});
