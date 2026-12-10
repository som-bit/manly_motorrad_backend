import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import mongoose from 'mongoose';
import { Categories } from '../src/models/categories.model.js';
import { Product } from '../src/models/product.models.js';

function isHttps(value) {
    try {
        return typeof value === 'string' && new URL(value).protocol === 'https:';
    } catch {
        return false;
    }
}

function makeProduct({ slug, stock, publicCatalog }, category) {
    return new Product({
        slug, publicationState: 'published', stock, category,
        name: publicCatalog.name, price: publicCatalog.price?.amount ?? 0,
        availability: publicCatalog.availability === 'in_stock',
        publicCatalog: { ...publicCatalog, category }
    });
}

export async function validateCatalogManifest(manifest) {
    if (!Array.isArray(manifest) || !manifest.length) throw new Error('Expected a non-empty JSON array of products');
    const slugs = new Set();
    for (const [index, part] of manifest.entries()) {
        const context = `Product ${index + 1}`;
        if (typeof part?.slug !== 'string' || typeof part.category !== 'string' ||
            !part.category.trim() || !Number.isSafeInteger(part.stock) || part.stock < 0 ||
            typeof part.publicCatalog?.name !== 'string' || !part.publicCatalog.name.trim()) {
            throw new Error(`${context}: slug, category, nonnegative whole stock, and public name are required`);
        }
        if (slugs.has(part.slug)) throw new Error(`${context}: duplicate slug ${part.slug}`);
        slugs.add(part.slug);
        const { price, media, availability } = part.publicCatalog;
        if (price != null && (!Number.isFinite(price.amount) || price.amount < 0 || price.currency !== 'INR')) {
            throw new Error(`${context}: price must be null or a nonnegative amount in INR rupees`);
        }
        if (media !== undefined && (!Array.isArray(media) || media.some(item =>
            !isHttps(item?.url) || (item.credit?.url != null && !isHttps(item.credit.url))))) {
            throw new Error(`${context}: use absolute HTTPS media and credit URLs`);
        }
        if (availability === 'in_stock' && part.stock === 0) {
            throw new Error(`${context}: in-stock products require positive shelf stock`);
        }
        const product = makeProduct(part, new mongoose.Types.ObjectId());
        await product.validate().catch(error => {
            throw new Error(`${context}: invalid fields: ${Object.keys(error.errors ?? {}).join(', ')}`);
        });
    }
}

export async function importCatalog(manifest) {
    await validateCatalogManifest(manifest);
    await Promise.all([Categories.init(), Product.init()]);
    const names = [...new Set(manifest.map(part => part.category.trim()))];
    const existingCategories = await Categories.find({ name: { $in: names } }).select('name');
    const categories = new Map(existingCategories.map(category => [category.name, category._id]));
    const existingProducts = await Product.find({ slug: { $in: manifest.map(part => part.slug) } })
        .select('slug publicationState stock category publicCatalog');
    const bySlug = new Map(existingProducts.map(part => [part.slug, part]));
    for (const part of manifest) {
        const existing = bySlug.get(part.slug);
        if (!existing) continue;
        const category = categories.get(part.category.trim());
        const expected = makeProduct(part, category);
        if (!category || existing.publicationState !== 'published' || existing.stock !== expected.stock ||
            !category.equals(existing.category) ||
            !isDeepStrictEqual(existing.publicCatalog?.toObject(), expected.publicCatalog.toObject())) {
            throw new Error(`Existing product differs: ${part.slug}. Import leaves existing products untouched.`);
        }
    }

    let created = 0;
    for (const part of manifest) {
        if (bySlug.has(part.slug)) continue;
        const name = part.category.trim();
        if (!categories.has(name)) {
            const category = await Categories.findOneAndUpdate({ name }, { $setOnInsert: { name } },
                { returnDocument: 'after', upsert: true, runValidators: true });
            categories.set(name, category._id);
        }
        await makeProduct(part, categories.get(name)).save();
        created++;
    }
    return { created, skipped: manifest.length - created };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const [filename, option, ...extra] = process.argv.slice(2);
        if (!filename || (option && option !== '--apply') || extra.length) {
            throw new Error('Usage: npm run catalog:import -- <manifest.json> [--apply]');
        }
        const manifest = JSON.parse(await readFile(filename, 'utf8'));
        if (option === '--apply') {
            const { CATALOG_IMPORT_MONGODB_URI, CATALOG_IMPORT_DB_NAME } = process.env;
            if (!CATALOG_IMPORT_MONGODB_URI?.trim() || !CATALOG_IMPORT_DB_NAME?.trim()) {
                throw new Error('Set CATALOG_IMPORT_MONGODB_URI and CATALOG_IMPORT_DB_NAME explicitly');
            }
            await mongoose.connect(CATALOG_IMPORT_MONGODB_URI, { dbName: CATALOG_IMPORT_DB_NAME.trim() });
            console.log(await importCatalog(manifest));
        } else {
            await validateCatalogManifest(manifest);
            console.log(`Validated ${manifest.length} products. Dry run made no database connection.`);
        }
    } catch (error) {
        console.error(error instanceof SyntaxError ? 'Invalid catalogue JSON' : error.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}
