import { Product } from '../../models/product.models.js';
import { Categories } from '../../models/categories.model.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';

const keyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const published = { publicationState: 'published' };
const projection = 'slug publicCatalog';

function invalid(field, message) {
    throw new ApiError(400, 'Invalid catalogue query', [{ field, message }]);
}

function parseQuery(query) {
    for (const [key, value] of Object.entries(query)) {
        if (!['model', 'category', 'page', 'limit'].includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    const integer = (key, fallback, max) => {
        if (query[key] === undefined) return fallback;
        const n = Number(query[key]);
        if (!/^[1-9][0-9]*$/.test(query[key]) || !Number.isSafeInteger(n) || n > max) {
            invalid(key, `Must be an integer from 1 to ${max}`);
        }
        return n;
    };
    const page = integer('page', 1, Number.MAX_SAFE_INTEGER);
    const limit = integer('limit', 12, 100);
    if (!Number.isSafeInteger((page - 1) * limit)) invalid('page', 'Page offset is too large');
    if (query.model !== undefined && !keyPattern.test(query.model)) invalid('model', 'Must be a lowercase model key');
    if (query.category !== undefined && !/^[a-fA-F0-9]{24}$/.test(query.category)) invalid('category', 'Must be a category ID');
    const filter = { ...published };
    if (query.model) filter['publicCatalog.fitment.entries.model'] = query.model;
    if (query.category) filter['publicCatalog.category'] = query.category;
    return { page, limit, filter };
}

// Explicit field mapping is deliberate: newly added storage fields stay private.
function serialize(product, detail = false) {
    const p = product.publicCatalog || {};
    const category = p.category;
    const result = {
        slug: product.slug,
        name: p.name,
        category: category ? { id: String(category._id), name: category.name } : null,
        media: (p.media || []).map(m => ({
            url: m.url, alt: m.alt,
            credit: { name: m.credit.name, url: m.credit.url ?? null }
        })),
        price: p.price ? { amount: p.price.amount, currency: p.price.currency } : null,
        availability: p.availability ?? null,
        leadTime: p.leadTime ? { minDays: p.leadTime.minDays, maxDays: p.leadTime.maxDays, note: p.leadTime.note ?? null } : null
    };
    if (detail) Object.assign(result, {
        description: p.description ?? null,
        fitment: {
            status: p.fitment?.status ?? 'unknown',
            entries: (p.fitment?.entries || []).map(f => ({
                model: f.model, modelName: f.modelName, years: f.years ?? null, variant: f.variant ?? null
            })),
            notes: p.fitment?.notes ?? null
        },
        installationNotes: p.installationNotes ?? null,
        instagramUrl: p.instagramUrl ?? null,
        instagramCredit: p.instagramCredit ?? null,
        instagramEmbedEnabled: p.instagramEmbedEnabled === true
    });
    return result;
}

async function filterOptions() {
    const [models, categories] = await Promise.all([
        Product.aggregate([
            { $match: published },
            { $unwind: '$publicCatalog.fitment.entries' },
            { $group: { _id: { product: '$_id', model: '$publicCatalog.fitment.entries.model' }, name: { $first: '$publicCatalog.fitment.entries.modelName' } } },
            { $sort: { '_id.product': 1 } },
            { $group: { _id: '$_id.model', name: { $first: '$name' }, count: { $sum: 1 } } },
            { $sort: { _id: 1 } }
        ]),
        Product.aggregate([
            { $match: published },
            { $group: { _id: '$publicCatalog.category', count: { $sum: 1 } } },
            { $lookup: { from: Categories.collection.name, localField: '_id', foreignField: '_id', as: 'category' } },
            { $unwind: '$category' },
            { $sort: { _id: 1 } }
        ])
    ]);
    return {
        models: models.map(m => ({ key: m._id, name: m.name, count: m.count })),
        categories: categories.map(c => ({ id: String(c._id), name: c.category.name, count: c.count }))
    };
}

export const listCatalogProducts = asyncHandler(async (req, res) => {
    const { page, limit, filter } = parseQuery(req.query);
    const [products, total, filters] = await Promise.all([
        Product.find(filter).select(projection).sort({ slug: 1 }).skip((page - 1) * limit).limit(limit)
            .populate('publicCatalog.category', 'name').lean(),
        Product.countDocuments(filter),
        filterOptions()
    ]);
    res.status(200).json(new ApiResponse(200, {
        products: products.map(p => serialize(p)),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        filters
    }, 'Catalogue products retrieved successfully'));
});

export const getCatalogProduct = asyncHandler(async (req, res) => {
    if (!keyPattern.test(req.params.slug)) throw new ApiError(400, 'Invalid product slug');
    if (Object.keys(req.query).length) invalid(Object.keys(req.query)[0], 'Unsupported parameter');
    const product = await Product.findOne({ ...published, slug: req.params.slug }).select(projection)
        .populate('publicCatalog.category', 'name').lean();
    if (!product) throw new ApiError(404, 'Product not found');
    res.status(200).json(new ApiResponse(200, serialize(product, true), 'Catalogue product retrieved successfully'));
});
