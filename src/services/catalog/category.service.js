import { Categories } from '../../models/categories.model.js';
import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { invalid } from '../../utils/request-validation.js';
import { keyFor } from '../../utils/slug.js';
import { recordAudit } from '../owner/audit.service.js';

// Two simultaneous writes may introduce the same new category.
export async function findOrCreateCategory(name) {
    try {
        return await Categories.findOneAndUpdate({ name },
            { $setOnInsert: { name } }, { upsert: true, returnDocument: 'after', runValidators: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        const category = await Categories.findOne({ name });
        if (!category) throw error;
        return category;
    }
}

function conflict(code, message) {
    return new ApiError(409, message, [{ field: 'category', message, code }]);
}

const iso = date => date?.toISOString() ?? null;
function categoryView(category, productCount) {
    return {
        id: String(category._id), name: category.name, slug: category.slug ?? null,
        description: category.description ?? null,
        parentId: category.parentCategory ? String(category.parentCategory) : null,
        sortOrder: category.sortOrder ?? 0, productCount,
        createdAt: iso(category.createdAt), updatedAt: iso(category.updatedAt)
    };
}

// Published product counts for the public list; every non-archived product for the owner.
async function productCounts(publishedOnly) {
    const match = publishedOnly ? { publicationState: 'published' } : { publicationState: { $ne: 'archived' } };
    const rows = await Product.aggregate([
        { $match: match },
        { $group: { _id: { $ifNull: ['$publicCatalog.category', '$category'] }, count: { $sum: 1 } } }
    ]);
    return new Map(rows.map(row => [String(row._id), row.count]));
}

export async function listCategories({ publishedOnly = false } = {}) {
    const [categories, counts] = await Promise.all([
        Categories.find().sort({ sortOrder: 1, name: 1, _id: 1 }).limit(500).lean(),
        productCounts(publishedOnly)
    ]);
    const views = categories.map(category => categoryView(category, counts.get(String(category._id)) ?? 0));
    return publishedOnly ? views.filter(view => view.productCount > 0) : views;
}

async function requireCategory(id) {
    const category = await Categories.findById(id).lean();
    if (!category) throw new ApiError(404, 'Category not found');
    return category;
}

async function uniqueSlug(name, excludeId = null) {
    const slug = keyFor(name);
    if (!slug) invalid('name', 'Include letters or numbers in the category name');
    if (await Categories.exists({ slug, ...(excludeId && { _id: { $ne: excludeId } }) })) {
        throw conflict('category_exists', 'A category with that name already exists');
    }
    return slug;
}

async function parentId(value, selfId = null) {
    if (value === null || value === undefined) return null;
    if (selfId && String(value) === String(selfId)) invalid('parentId', 'A category cannot be its own parent');
    const parent = await requireCategory(value).catch(() => invalid('parentId', 'Parent category not found'));
    if (parent.parentCategory) invalid('parentId', 'Categories nest one level deep');
    return parent._id;
}

async function countFor(id) {
    return (await productCounts(false)).get(String(id)) ?? 0;
}

export async function createCategory(actor, { name, description = null, parentId: parent, sortOrder = 0 }) {
    const slug = await uniqueSlug(name);
    let category;
    try {
        category = await Categories.create({ name, slug, description, parentCategory: await parentId(parent), sortOrder });
    } catch (error) {
        if (error.code === 11000) throw conflict('category_exists', 'A category with that name already exists');
        throw error;
    }
    await recordAudit(actor, 'category.created', { type: 'category', id: category._id });
    return categoryView(category.toObject(), 0);
}

export async function updateCategory(actor, id, changes) {
    const current = await requireCategory(id);
    const set = {};
    if ('name' in changes) Object.assign(set, { name: changes.name, slug: await uniqueSlug(changes.name, current._id) });
    if ('description' in changes) set.description = changes.description;
    if ('sortOrder' in changes) set.sortOrder = changes.sortOrder;
    if ('parentId' in changes) {
        if (changes.parentId && await Categories.exists({ parentCategory: current._id })) {
            invalid('parentId', 'A category with subcategories cannot become a subcategory');
        }
        set.parentCategory = await parentId(changes.parentId, current._id);
    }
    let saved;
    try {
        saved = await Categories.findByIdAndUpdate(id, { $set: set }, { returnDocument: 'after', runValidators: true }).lean();
    } catch (error) {
        if (error.code === 11000) throw conflict('category_exists', 'A category with that name already exists');
        throw error;
    }
    if (!saved) throw new ApiError(404, 'Category not found');
    await recordAudit(actor, 'category.updated', { type: 'category', id });
    return categoryView(saved, await countFor(id));
}

// Only an unused category can go: products, including archived ones, keep their reference.
export async function deleteCategory(actor, id) {
    await requireCategory(id);
    if (await Product.exists({ $or: [{ category: id }, { 'publicCatalog.category': id }] })) {
        throw conflict('category_in_use', 'Move this category\'s products first');
    }
    if (await Categories.exists({ parentCategory: id })) {
        throw conflict('category_in_use', 'Remove or move its subcategories first');
    }
    await Categories.deleteOne({ _id: id });
    await recordAudit(actor, 'category.deleted', { type: 'category', id });
}
