import { Product, maxFitmentEntries, productFinishes, productWeaves, skuPattern } from '../../models/product.models.js';
import { findOrCreateCategory } from './category.service.js';
import { ApiError } from '../../utils/api_error.js';
import { canonicalInstagramUrl, instagramUrlError } from '../../utils/instagram-url.js';
import { versionedUrl } from '../../utils/image-upload.js';
import { log } from '../../utils/logger.js';
import { escapeRegex, invalid, text } from '../../utils/request-validation.js';
import { stockProduct, stockProductFields } from '../checkout/shelf-inventory.js';
import { keyFor } from '../../utils/slug.js';
import { recordAudit } from '../owner/audit.service.js';
import { reservedUnits } from '../owner/inventory.service.js';

export const publicationStates = ['draft', 'published', 'unpublished', 'archived'];
const availabilities = ['in_stock', 'out_of_stock', 'made_to_order', 'coming_soon'];
const notArchived = { publicationState: { $ne: 'archived' } };
const iso = date => date?.toISOString() ?? null;

export function productConflict(field, code, message) {
    log('debug', 'owner.product_conflict', { code });
    return new ApiError(409, message, [{ field, message, code }]);
}
export const archivedConflict = () => productConflict('product', 'product_archived', 'Archived products cannot be changed');

export const mediaId = media => media.imageId ? String(media.imageId) : 'legacy';

function specsView(specs) {
    if (!specs) return null;
    const dimensions = specs.dimensions;
    return {
        weave: specs.weave ?? null, finish: specs.finish ?? null,
        dimensions: dimensions ? {
            lengthMm: dimensions.lengthMm ?? null, widthMm: dimensions.widthMm ?? null,
            heightMm: dimensions.heightMm ?? null, weightGrams: dimensions.weightGrams ?? null
        } : null,
        warranty: specs.warranty ? { months: specs.warranty.months, terms: specs.warranty.terms ?? null } : null
    };
}
export { specsView as productSpecsView };

export function ownerProduct(product, reserved = 0) {
    const catalog = product.publicCatalog ?? {};
    const category = catalog.category;
    const media = catalog.media?.[0];
    const stock = Number.isFinite(product.stock) ? product.stock : 0;
    return {
        id: String(product._id), slug: product.slug ?? null,
        publicationState: product.publicationState ?? 'draft',
        name: catalog.name ?? product.name ?? null, description: catalog.description ?? null,
        category: category?._id ? { id: String(category._id), name: category.name ?? null } : null,
        model: catalog.fitment?.entries?.[0]?.modelName ?? null,
        availability: catalog.availability ?? null,
        stock,
        price: catalog.price ? { amount: catalog.price.amount, currency: catalog.price.currency } : null,
        leadTime: catalog.leadTime ? { minDays: catalog.leadTime.minDays, maxDays: catalog.leadTime.maxDays } : null,
        imageUrl: versionedUrl(media), alt: media?.alt ?? null,
        instagramUrl: catalog.instagramUrl ?? null, instagramCredit: catalog.instagramCredit ?? null,
        instagramEmbedEnabled: catalog.instagramEmbedEnabled === true,
        sku: product.sku ?? null,
        featured: product.featured === true, featuredRank: product.featuredRank ?? null,
        lowStockThreshold: product.lowStockThreshold ?? null,
        reservedStock: reserved, onHandStock: stock + reserved,
        fitment: {
            status: catalog.fitment?.status ?? 'unknown',
            entries: (catalog.fitment?.entries ?? []).map(entry => ({
                model: entry.model, modelName: entry.modelName, years: entry.years ?? null, variant: entry.variant ?? null
            })),
            notes: catalog.fitment?.notes ?? null
        },
        specs: specsView(catalog.specs),
        installationNotes: catalog.installationNotes ?? null,
        media: (catalog.media ?? []).map(entry => ({ id: mediaId(entry), url: versionedUrl(entry), alt: entry.alt })),
        createdAt: iso(product.createdAt), updatedAt: iso(product.updatedAt)
    };
}

const findProduct = filter => Product.findOne(filter).populate('publicCatalog.category', 'name').lean();

async function requireProduct(id) {
    const product = await findProduct({ _id: id });
    if (!product) throw new ApiError(404, 'Product not found');
    return product;
}

async function withReserved(product) {
    const reserved = await reservedUnits([product._id]);
    return ownerProduct(product, reserved.get(String(product._id)) ?? 0);
}

export async function listProducts({ state, q, featured, lowStock, page, limit }) {
    const filter = {};
    if (state !== undefined) filter.publicationState = state === 'draft' ? { $in: ['draft', null] } : state;
    if (q !== undefined) {
        const pattern = new RegExp(escapeRegex(q), 'i');
        filter.$or = [{ 'publicCatalog.name': pattern }, { name: pattern }, { slug: pattern }, { sku: pattern }];
    }
    if (featured !== undefined) filter.featured = featured ? true : { $ne: true };
    if (lowStock !== undefined) Object.assign(filter, lowStock);
    const [products, total] = await Promise.all([
        Product.find(filter).populate('publicCatalog.category', 'name').sort({ updatedAt: -1, _id: -1 })
            .skip((page - 1) * limit).limit(limit).lean(),
        Product.countDocuments(filter)
    ]);
    const reserved = await reservedUnits(products.map(product => product._id));
    log('debug', 'owner.products_listed', { resultCount: products.length, filtered: Object.keys(filter).length > 0 });
    return {
        products: products.map(product => ownerProduct(product, reserved.get(String(product._id)) ?? 0)),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    };
}

export async function getProduct(id) {
    return withReserved(await requireProduct(id));
}

function optionalText(value, field, max) {
    if (value === null || (typeof value === 'string' && !value.trim())) return null;
    return text(value, field, max);
}

function plainObject(value, field, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field, 'Must be an object');
    for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(`${field}.${key}`, 'Unsupported field');
    return value;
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

function skuInput(value) {
    if (value === null) return null;
    const sku = text(value, 'sku', 40).toUpperCase();
    if (!skuPattern.test(sku)) invalid('sku', 'Use up to 40 letters, digits, hyphens or underscores');
    return sku;
}

const thisYear = () => new Date().getUTCFullYear();
function fitmentInput(value) {
    const input = plainObject(value, 'fitment', ['entries', 'notes']);
    if (!Array.isArray(input.entries) || input.entries.length > maxFitmentEntries) {
        invalid('fitment.entries', `Use a list of at most ${maxFitmentEntries} bikes`);
    }
    const entries = input.entries.map((raw, index) => {
        const field = `fitment.entries.${index}`;
        const entry = plainObject(raw, field, ['modelName', 'years', 'variant']);
        const modelName = text(entry.modelName, `${field}.modelName`, 100);
        const model = keyFor(modelName);
        if (!model) invalid(`${field}.modelName`, 'Include letters or numbers in the model name');
        let years = null;
        if (entry.years !== undefined && entry.years !== null) {
            if (!Array.isArray(entry.years) || !entry.years.length || entry.years.length > 60 ||
                entry.years.some(year => !Number.isInteger(year) || year < 1950 || year > thisYear() + 2)) {
                invalid(`${field}.years`, 'Use a list of model years from 1950, or null for every year');
            }
            years = [...new Set(entry.years)].sort((a, b) => a - b);
        }
        const variant = entry.variant === undefined ? null : optionalText(entry.variant, `${field}.variant`, 100);
        return { model, modelName, years, variant };
    });
    const notes = input.notes === undefined ? null : optionalText(input.notes, 'fitment.notes', 1000);
    return { status: entries.length ? 'known' : 'unknown', entries, notes };
}

function measure(value, field) {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100000) {
        invalid(field, 'Use a number from 0 to 100000, or null');
    }
    return value;
}

function specsInput(value) {
    if (value === null) return null;
    const input = plainObject(value, 'specs', ['weave', 'finish', 'dimensions', 'warranty']);
    const weave = input.weave ?? null;
    if (weave !== null && !productWeaves.includes(weave)) invalid('specs.weave', `Use one of ${productWeaves.join(', ')}`);
    const finish = input.finish ?? null;
    if (finish !== null && !productFinishes.includes(finish)) invalid('specs.finish', `Use one of ${productFinishes.join(', ')}`);
    let dimensions = null;
    if (input.dimensions !== undefined && input.dimensions !== null) {
        const raw = plainObject(input.dimensions, 'specs.dimensions', ['lengthMm', 'widthMm', 'heightMm', 'weightGrams']);
        dimensions = Object.fromEntries(['lengthMm', 'widthMm', 'heightMm', 'weightGrams']
            .map(key => [key, measure(raw[key], `specs.dimensions.${key}`)]));
    }
    let warranty = null;
    if (input.warranty !== undefined && input.warranty !== null) {
        const raw = plainObject(input.warranty, 'specs.warranty', ['months', 'terms']);
        if (!Number.isInteger(raw.months) || raw.months < 0 || raw.months > 120) {
            invalid('specs.warranty.months', 'Use a whole number of months from 0 to 120');
        }
        warranty = { months: raw.months, terms: raw.terms === undefined ? null : optionalText(raw.terms, 'specs.warranty.terms', 1000) };
    }
    return { weave, finish, dimensions, warranty };
}

function nullableWhole(value, field, max) {
    if (value === null) return null;
    if (!Number.isSafeInteger(value) || value < 0 || value > max) invalid(field, `Use a whole number from 0 to ${max}, or null`);
    return value;
}

export const editableFields = ['name', 'category', 'description', 'model', 'availability', 'leadTime', 'alt',
    'instagramUrl', 'instagramCredit', 'instagramEmbedEnabled', 'sku', 'fitment', 'specs', 'installationNotes',
    'featured', 'featuredRank', 'lowStockThreshold'];

// Validates an edit and returns the $set and $unset documents. Every check
// runs before the write, because update validators skip document hooks.
async function editChanges(input, current) {
    const set = {}, unset = {};
    const catalog = current.publicCatalog ?? {};
    if ('model' in input && 'fitment' in input) invalid('model', 'Send model or fitment, not both');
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
    if ('fitment' in input) set['publicCatalog.fitment'] = fitmentInput(input.fitment);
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
    if ('sku' in input) {
        const sku = skuInput(input.sku);
        if (sku === null) unset.sku = '';
        else {
            if (await Product.exists({ sku, _id: { $ne: current._id } })) {
                throw productConflict('sku', 'sku_taken', 'Another product already uses this SKU');
            }
            set.sku = sku;
        }
    }
    if ('specs' in input) set['publicCatalog.specs'] = specsInput(input.specs);
    if ('installationNotes' in input) {
        set['publicCatalog.installationNotes'] = optionalText(input.installationNotes, 'installationNotes', 2000);
    }
    if ('featured' in input) {
        if (typeof input.featured !== 'boolean') invalid('featured', 'Must be a boolean');
        set.featured = input.featured;
    }
    if ('featuredRank' in input) set.featuredRank = nullableWhole(input.featuredRank, 'featuredRank', 10000);
    if ('lowStockThreshold' in input) set.lowStockThreshold = nullableWhole(input.lowStockThreshold, 'lowStockThreshold', 100000);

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

export async function updateProduct(actor, id, input, expected) {
    const fields = Object.keys(input);
    const current = await requireProduct(id);
    if (current.publicationState === 'archived') throw archivedConflict();
    const changed = () => productConflict('expectedUpdatedAt', 'product_changed', 'Product changed');
    if (iso(current.updatedAt) !== expected.toISOString()) throw changed();
    const { set, unset } = await editChanges(input, current);

    let saved;
    try {
        saved = await Product.findOneAndUpdate({ _id: id, updatedAt: current.updatedAt, ...notArchived },
            { $set: set, ...(Object.keys(unset).length && { $unset: unset }) },
            { returnDocument: 'after', runValidators: true }).populate('publicCatalog.category', 'name').lean();
    } catch (error) {
        if (error.code === 11000) throw productConflict('sku', 'sku_taken', 'Another product already uses this SKU');
        throw error;
    }
    if (!saved) {
        const latest = await requireProduct(id);
        if (latest.publicationState === 'archived') throw archivedConflict();
        throw changed();
    }
    log('debug', 'owner.product_updated', { fieldCount: fields.length });
    await recordAudit(actor, 'product.updated', { type: 'product', id }, { fieldCount: fields.length });
    return withReserved(saved);
}

// A new product starts as a draft with a stable slug from its name.
export async function createProduct(actor, { name, category: categoryName, description, sku, price }) {
    const slug = keyFor(name);
    if (!slug) invalid('name', 'Include letters or numbers for the product link');
    if (sku && await Product.exists({ sku })) throw productConflict('sku', 'sku_taken', 'Another product already uses this SKU');
    if (await Product.exists({ slug })) throw productConflict('name', 'slug_taken', 'A product with that name already exists');
    const category = await findOrCreateCategory(categoryName);
    let product;
    try {
        product = await Product.create({
            name, slug, description: description ?? '', category: category._id, price: price ?? 0, stock: 0, availability: false,
            publicationState: 'draft', ...(sku && { sku }),
            publicCatalog: {
                name, category: category._id, description: description ?? null,
                price: price === null ? null : { amount: price, currency: 'INR' },
                fitment: { status: 'unknown', entries: [] }, media: []
            }
        });
    } catch (error) {
        if (error.code === 11000) throw productConflict('name', 'slug_taken', 'A product with that name or SKU already exists');
        throw error;
    }
    log('info', 'owner.product_created');
    await recordAudit(actor, 'product.created', { type: 'product', id: product._id });
    return getProduct(product._id);
}

export async function setPublication(actor, id, state) {
    for (let attempt = 0; attempt < 4; attempt++) {
        const current = await requireProduct(id);
        if (current.publicationState === 'archived') throw archivedConflict();
        if (current.publicationState === state) return withReserved(current);
        if (state === 'published' && (!current.slug || !current.publicCatalog?.name)) {
            throw productConflict('state', 'not_publishable', 'This product needs a slug and a public name before it can be published');
        }
        const saved = await Product.findOneAndUpdate({ _id: id, publicationState: current.publicationState ?? { $exists: false } },
            { $set: { publicationState: state } }, { returnDocument: 'after' }).populate('publicCatalog.category', 'name').lean();
        if (saved) {
            log('debug', 'owner.product_publication_set', { state });
            await recordAudit(actor, 'product.publication_set', { type: 'product', id }, { state });
            return withReserved(saved);
        }
    }
    throw productConflict('state', 'product_changed', 'Product changed');
}

export async function setPrice(actor, id, amount, expectedAmount) {
    const priceFilter = expectedAmount === null
        ? { 'publicCatalog.price': null }
        : { 'publicCatalog.price.amount': expectedAmount, 'publicCatalog.price.currency': 'INR' };
    // Orders keep the unit price captured at reservation; only new quotes change.
    const saved = await Product.findOneAndUpdate({ _id: id, ...notArchived, ...priceFilter },
        { $set: { price: amount, 'publicCatalog.price': { amount, currency: 'INR' } } },
        { returnDocument: 'after', runValidators: true }).select(stockProductFields).lean();
    if (!saved) {
        const current = await requireProduct(id);
        if (current.publicationState === 'archived') throw archivedConflict();
        throw productConflict('expectedAmount', 'price_changed', 'Product price changed');
    }
    log('debug', 'owner.product_price_updated');
    await recordAudit(actor, 'product.price_set', { type: 'product', id }, { amountPaise: Math.round(amount * 100) });
    return stockProduct(saved);
}

// Soft delete: orders and reviews keep their product reference, and the
// product leaves the catalogue, carts and checkout immediately.
// Returns the archived product, or null when it does not exist. Repeating it is harmless.
export async function archiveProduct(id, actor = null) {
    const saved = await Product.findOneAndUpdate({ _id: id }, { $set: { publicationState: 'archived' } }, { returnDocument: 'after' })
        .populate('publicCatalog.category', 'name').lean();
    if (saved) {
        log('debug', 'owner.product_archived');
        if (actor) await recordAudit(actor, 'product.archived', { type: 'product', id });
    }
    return saved;
}
