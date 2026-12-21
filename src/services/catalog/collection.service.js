import { Collection, maxCollectionProducts } from '../../models/collection.model.js';
import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { invalid } from '../../utils/request-validation.js';
import { keyFor } from '../../utils/slug.js';
import { recordAudit } from '../owner/audit.service.js';

const iso = date => date?.toISOString() ?? null;

function conflict(code, message) {
    return new ApiError(409, message, [{ field: 'collection', message, code }]);
}

function ownerView(collection) {
    return {
        id: String(collection._id), slug: collection.slug, name: collection.name,
        description: collection.description ?? null,
        productIds: (collection.products ?? []).map(String),
        published: collection.published === true, featured: collection.featured === true,
        featuredRank: collection.featuredRank ?? null,
        createdAt: iso(collection.createdAt), updatedAt: iso(collection.updatedAt)
    };
}

async function requireCollection(id) {
    const collection = await Collection.findById(id).lean();
    if (!collection) throw new ApiError(404, 'Collection not found');
    return collection;
}

export async function listOwnerCollections() {
    const rows = await Collection.find().sort({ featured: -1, featuredRank: 1, name: 1, _id: 1 }).limit(500).lean();
    return rows.map(ownerView);
}

export async function getOwnerCollection(id) {
    return ownerView(await requireCollection(id));
}

async function slugFor(name, excludeId = null) {
    const slug = keyFor(name);
    if (!slug) invalid('name', 'Include letters or numbers in the collection name');
    if (await Collection.exists({ slug, ...(excludeId && { _id: { $ne: excludeId } }) })) {
        throw conflict('collection_exists', 'A collection with that name already exists');
    }
    return slug;
}

async function saveOrConflict(work) {
    try {
        return await work();
    } catch (error) {
        if (error.code === 11000) throw conflict('collection_exists', 'A collection with that name already exists');
        throw error;
    }
}

export async function createCollection(actor, fields) {
    const slug = await slugFor(fields.name);
    const collection = await saveOrConflict(() => Collection.create({ ...fields, slug }));
    await recordAudit(actor, 'collection.created', { type: 'collection', id: collection._id });
    return ownerView(collection.toObject());
}

// Renaming keeps the slug so storefront links stay stable.
export async function updateCollection(actor, id, changes) {
    await requireCollection(id);
    const saved = await saveOrConflict(() =>
        Collection.findByIdAndUpdate(id, { $set: changes }, { returnDocument: 'after', runValidators: true }).lean());
    if (!saved) throw new ApiError(404, 'Collection not found');
    await recordAudit(actor, 'collection.updated', { type: 'collection', id });
    return ownerView(saved);
}

export async function setCollectionProducts(actor, id, productIds) {
    await requireCollection(id);
    if (productIds.length > maxCollectionProducts) invalid('productIds', `Use at most ${maxCollectionProducts} products`);
    if (new Set(productIds).size !== productIds.length) invalid('productIds', 'List each product once');
    const found = await Product.countDocuments({ _id: { $in: productIds }, publicationState: { $ne: 'archived' } });
    if (found !== productIds.length) invalid('productIds', 'Every product must exist and not be archived');
    const saved = await Collection.findByIdAndUpdate(id, { $set: { products: productIds } }, { returnDocument: 'after', runValidators: true }).lean();
    if (!saved) throw new ApiError(404, 'Collection not found');
    await recordAudit(actor, 'collection.products_set', { type: 'collection', id }, { productCount: productIds.length });
    return ownerView(saved);
}

export async function deleteCollection(actor, id) {
    const removed = await Collection.findByIdAndDelete(id).lean();
    if (!removed) throw new ApiError(404, 'Collection not found');
    await recordAudit(actor, 'collection.deleted', { type: 'collection', id });
}

function publicSummary(collection, productCount) {
    return {
        slug: collection.slug, name: collection.name, description: collection.description ?? null,
        featured: collection.featured === true, productCount
    };
}

async function publishedCounts(collections) {
    const ids = [...new Set(collections.flatMap(collection => collection.products.map(String)))];
    const published = new Set((await Product.find({ _id: { $in: ids }, publicationState: 'published' }).select('_id').lean())
        .map(product => String(product._id)));
    return collection => collection.products.filter(id => published.has(String(id))).length;
}

export async function listPublicCollections({ featured }) {
    const filter = { published: true, ...(featured && { featured: true }) };
    const rows = await Collection.find(filter).sort({ featured: -1, featuredRank: 1, name: 1, _id: 1 }).limit(100).lean();
    const count = await publishedCounts(rows);
    return rows.map(collection => publicSummary(collection, count(collection)));
}

// The collection with its published products in the owner's order.
export async function getPublicCollection(slug, serialize) {
    const collection = await Collection.findOne({ slug, published: true }).lean();
    if (!collection) return null;
    const products = await Product.find({ _id: { $in: collection.products }, publicationState: 'published' })
        .select('slug publicCatalog featured').populate('publicCatalog.category', 'name').lean();
    const byId = new Map(products.map(product => [String(product._id), product]));
    const ordered = collection.products.map(id => byId.get(String(id))).filter(Boolean);
    return { ...publicSummary(collection, ordered.length), products: ordered.map(product => serialize(product)) };
}
