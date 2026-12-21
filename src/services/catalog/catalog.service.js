import mongoose from 'mongoose';
import { Categories } from '../../models/categories.model.js';
import { Product } from '../../models/product.models.js';
import { thumbnailUrl, versionedUrl } from '../../utils/image-upload.js';
import { productSpecsView } from './owner-product.service.js';

const published = { publicationState: 'published' };
const projection = 'slug sku featured publicCatalog';

// Products without a price sort after priced ones in both price orders. Each
// order ends with _id so paging is stable when the leading keys tie.
// featured: owner-featured products first (by featuredRank, unranked last), then by slug.
const sortOrders = {
    featured: { unfeatured: 1, rank: 1, slug: 1, _id: 1 },
    newest: { createdAt: -1, _id: -1 },
    price_asc: { unpriced: 1, 'publicCatalog.price.amount': 1, _id: 1 },
    price_desc: { unpriced: 1, 'publicCatalog.price.amount': -1, _id: 1 }
};
export const catalogSorts = Object.freeze(Object.keys(sortOrders));
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// criteria: validated { model?, category? (ID string), featured?, q? (trimmed) }.
function catalogFilter({ model, category, featured, q }) {
    const filter = { ...published };
    if (model) filter['publicCatalog.fitment.entries.model'] = model;
    if (category) filter['publicCatalog.category'] = new mongoose.Types.ObjectId(category);
    if (featured) filter.featured = true;
    if (q !== undefined) {
        const pattern = new RegExp(escapeRegex(q), 'i');
        filter.$or = [{ 'publicCatalog.name': pattern }, { 'publicCatalog.description': pattern }];
    }
    return filter;
}

// Explicit field mapping is deliberate: newly added storage fields stay private.
export function serialize(product, detail = false) {
    const p = product.publicCatalog || {};
    const category = p.category;
    const result = {
        slug: product.slug,
        name: p.name,
        category: category ? { id: String(category._id), name: category.name } : null,
        media: (p.media || []).map(m => ({
            url: versionedUrl(m), thumbnailUrl: thumbnailUrl(m), alt: m.alt,
            credit: { name: m.credit.name, url: m.credit.url ?? null }
        })),
        price: p.price ? { amount: p.price.amount, currency: p.price.currency } : null,
        availability: p.availability ?? null,
        leadTime: p.leadTime ? { minDays: p.leadTime.minDays, maxDays: p.leadTime.maxDays, note: p.leadTime.note ?? null } : null,
        featured: product.featured === true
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
        instagramEmbedEnabled: p.instagramEmbedEnabled === true,
        sku: product.sku ?? null,
        specs: productSpecsView(p.specs)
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

// One page of published products, the total and the filter options.
export async function listCatalog({ page, limit, sort, criteria }) {
    const filter = catalogFilter(criteria);
    const [products, total, filters] = await Promise.all([
        Product.aggregate([
            { $match: filter },
            ...(sort.startsWith('price_') ? [{ $addFields: {
                unpriced: { $cond: [{ $isNumber: '$publicCatalog.price.amount' }, 0, 1] }
            } }] : []),
            ...(sort === 'featured' ? [{ $addFields: {
                unfeatured: { $cond: [{ $eq: ['$featured', true] }, 0, 1] },
                rank: { $cond: [{ $isNumber: '$featuredRank' }, '$featuredRank', Number.MAX_SAFE_INTEGER] }
            } }] : []),
            { $sort: sortOrders[sort] },
            { $skip: (page - 1) * limit },
            { $limit: limit },
            { $project: { slug: 1, featured: 1, publicCatalog: 1 } }
        ]).then(rows => Product.populate(rows, { path: 'publicCatalog.category', select: 'name', options: { lean: true } })),
        Product.countDocuments(filter),
        filterOptions()
    ]);
    return {
        products: products.map(p => serialize(p)),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        filters
    };
}

export async function findCatalogProduct(slug) {
    const product = await Product.findOne({ ...published, slug }).select(projection)
        .populate('publicCatalog.category', 'name').lean();
    return product ? serialize(product, true) : null;
}
