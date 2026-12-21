import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { encodeProductImage } from '../../utils/image-upload.js';
import { activeStorage } from '../../container.js';
import { imageHash } from '../../utils/image-upload.js';
import { imageCache, removeImage, saveImage } from '../storage/image-storage.service.js';
import { findOrCreateCategory } from './category.service.js';

const duplicate = () => new ApiError(409, 'A product with that name already exists');

// Quick publish from the owner's upload form. fields are validated by the
// controller: { name, slug, categoryName, description, model, modelName,
// availability, stock, amount (rupee string or ''), minDays, maxDays, alt,
// instagram: { instagramUrl, instagramCredit, instagramEmbedEnabled }, image: { bytes, mime } }.
// With STORAGE_PROVIDER=mongo the photo is kept on the product (the original
// behaviour and URL). With object storage it is a gallery photo like any other.
export async function createPublishedProduct(fields) {
    const { name, slug, description, model, modelName, availability, stock, amount, minDays, maxDays, alt, instagram, image } = fields;
    if (await Product.exists({ slug })) throw duplicate();
    const category = await findOrCreateCategory(fields.categoryName);
    const encoded = await encodeProductImage(image.bytes);
    const productId = new mongoose.Types.ObjectId();
    const gallery = activeStorage().name !== 'mongo';
    const imageId = gallery ? new mongoose.Types.ObjectId() : null;
    const storage = gallery ? await saveImage({ productId, imageId, encoded }) : undefined;
    const media = gallery
        ? { imageId, version: encoded.hash, url: `/api/catalog/products/${slug}/images/${imageId}`, alt, credit: { name: 'Manly Motorrad' }, ...(storage && { storage }) }
        : { version: encoded.hash, url: `/api/catalog/products/${slug}/image`, alt, credit: { name: 'Manly Motorrad' } };
    try {
        await Product.create({
            _id: productId,
            name, slug, description, category: category._id, price: Number(amount), stock, availability: availability === 'in_stock',
            publicationState: 'published',
            publicCatalog: {
                name, category: category._id, description: description || null, availability, ...instagram,
                price: amount ? { amount: Number(amount), currency: 'INR' } : null,
                fitment: { status: model ? 'known' : 'unknown', entries: model ? [{ model, modelName }] : [] },
                leadTime: minDays === null ? null : { minDays, maxDays },
                media: [media]
            },
            ...(!gallery && { catalogueImage: encoded })
        });
    } catch (error) {
        if (gallery) await removeImage({ productId, imageId });
        if (error.code === 11000) throw duplicate();
        throw error;
    }
}

const asBuffer = value => (value == null ? null : Buffer.isBuffer(value) ? value : Buffer.from(value.buffer));

// The uploaded photo of a published product: { image: { mime, bytes, thumb, hash }, timing }, or null.
// The product is checked on every request without loading any photo bytes; the
// bytes (only the thumbnail or the full photo, never both) are read on a cache miss.
export async function publishedCatalogueImage(slug, { thumbnail = false } = {}) {
    const started = performance.now();
    const meta = await Product.findOne({ slug, publicationState: 'published' })
        .select({ _id: 1, 'catalogueImage.mime': 1, 'catalogueImage.hash': 1 }).lean();
    if (!meta?.catalogueImage?.mime) return null;
    const cacheKey = `legacy-${meta._id}-${meta.catalogueImage.hash ?? 'unhashed'}:${thumbnail ? 'thumb' : 'full'}`;
    const cached = imageCache().get(cacheKey);
    if (cached) return { image: cached, timing: { cache: 'hit', dbMs: performance.now() - started } };
    const read = field => Product.findById(meta._id).select({ [`catalogueImage.${field}`]: 1 }).lean();
    const loaded = thumbnail ? (await read('thumb'))?.catalogueImage : null;
    const stored = loaded?.thumb ? loaded : (await read('bytes'))?.catalogueImage;
    const bytes = asBuffer(stored?.bytes);
    const thumb = asBuffer(stored?.thumb);
    if (!bytes && !thumb) return null;
    const image = { mime: meta.catalogueImage.mime, bytes, thumb, hash: meta.catalogueImage.hash ?? imageHash(bytes ?? thumb) };
    imageCache().set(cacheKey, image, (bytes ?? thumb).length);
    return { image, timing: { cache: 'miss', dbMs: performance.now() - started } };
}
