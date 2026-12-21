import mongoose from 'mongoose';
import { Product, maxProductImages } from '../../models/product.models.js';
import { ProductImage } from '../../models/product-image.model.js';
import { ApiError } from '../../utils/api_error.js';
import { decodedImageMime, encodeProductImage, imageHash } from '../../utils/image-upload.js';
import { log } from '../../utils/logger.js';
import { invalid } from '../../utils/request-validation.js';
import { recordAudit } from '../owner/audit.service.js';
import { archivedConflict, getProduct, mediaId, productConflict } from './owner-product.service.js';

export async function editableProduct(id) {
    const product = await Product.findById(id).select('slug publicationState publicCatalog.media').lean();
    if (!product) throw new ApiError(404, 'Product not found');
    if (product.publicationState === 'archived') throw archivedConflict();
    return product;
}

const mediaOf = product => product.publicCatalog?.media ?? [];

// The media array is compared as a whole so concurrent gallery edits retry
// instead of overwriting each other. The comparison goes through the native
// collection: Mongoose would cast the expected array through the schema, adding
// defaults (imageId, credit.url) that photos stored by imports or older writes
// lack, and the match would then fail on an unchanged gallery.
export async function replaceMedia(product, media) {
    const invalidMedia = new Product({ publicCatalog: { media } }).validateSync(['publicCatalog.media']);
    if (invalidMedia) throw invalidMedia;
    const current = mediaOf(product);
    const unchanged = current.length ? { 'publicCatalog.media': current }
        : { $or: [{ 'publicCatalog.media': { $exists: false } }, { 'publicCatalog.media': { $size: 0 } }] };
    const saved = await Product.collection.updateOne(
        { _id: product._id, publicCatalog: { $type: 'object' }, ...unchanged },
        { $set: { 'publicCatalog.media': media, updatedAt: new Date() } });
    if (!saved.matchedCount) throw productConflict('media', 'media_changed', 'The gallery changed; reload it and try again');
}

export async function addProductImage(actor, productId, { bytes, alt }) {
    const mime = await decodedImageMime(bytes);
    if (!mime) invalid('photo', 'Upload a valid JPEG, PNG, or WebP photo, up to 16 megapixels');
    const product = await editableProduct(productId);
    if (!product.slug) throw productConflict('product', 'not_publishable', 'Give this product a slug before adding photos');
    if (mediaOf(product).length >= maxProductImages) {
        throw productConflict('photo', 'too_many_images', `A product holds at most ${maxProductImages} photos`);
    }
    const imageId = new mongoose.Types.ObjectId();
    const encoded = await encodeProductImage(bytes);
    await ProductImage.create({ _id: imageId, product: product._id, bytes: encoded.bytes, thumb: encoded.thumb, hash: encoded.hash, mime: encoded.mime });
    const entry = {
        imageId, version: encoded.hash, url: `/api/catalog/products/${product.slug}/images/${imageId}`, alt,
        credit: { name: 'Manly Motorrad', url: null }
    };
    try {
        await replaceMedia(product, [...mediaOf(product), entry]);
    } catch (error) {
        await ProductImage.deleteOne({ _id: imageId });
        throw error;
    }
    log('debug', 'owner.product_image_added', { imageCount: mediaOf(product).length + 1 });
    await recordAudit(actor, 'product.image_added', { type: 'product', id: productId });
    return getProduct(productId);
}

function requireEntry(product, id) {
    const index = mediaOf(product).findIndex(entry => mediaId(entry) === id);
    if (index === -1) throw new ApiError(404, 'Photo not found');
    return index;
}

export async function updateProductImage(actor, productId, id, { alt }) {
    const product = await editableProduct(productId);
    const media = mediaOf(product).map(entry => ({ ...entry }));
    media[requireEntry(product, id)].alt = alt;
    await replaceMedia(product, media);
    await recordAudit(actor, 'product.image_updated', { type: 'product', id: productId });
    return getProduct(productId);
}

export async function removeProductImage(actor, productId, id) {
    const product = await editableProduct(productId);
    const index = requireEntry(product, id);
    const [removed] = mediaOf(product).slice(index, index + 1);
    await replaceMedia(product, mediaOf(product).filter((_, position) => position !== index));
    if (removed.imageId) await ProductImage.deleteOne({ _id: removed.imageId, product: product._id });
    else await Product.updateOne({ _id: product._id }, { $unset: { catalogueImage: '' } });
    log('debug', 'owner.product_image_removed');
    await recordAudit(actor, 'product.image_removed', { type: 'product', id: productId });
    return getProduct(productId);
}

// ids must name every current photo exactly once; the first is the cover.
export async function reorderProductImages(actor, productId, ids) {
    const product = await editableProduct(productId);
    const media = mediaOf(product);
    const byId = new Map(media.map(entry => [mediaId(entry), entry]));
    if (ids.length !== media.length || new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) {
        invalid('imageIds', 'List every current photo id exactly once');
    }
    await replaceMedia(product, ids.map(id => byId.get(id)));
    await recordAudit(actor, 'product.images_reordered', { type: 'product', id: productId }, { imageCount: ids.length });
    return getProduct(productId);
}

// Public: a gallery photo of a published product.
export async function publishedProductImage(slug, imageId) {
    const product = await Product.findOne({ slug, publicationState: 'published', 'publicCatalog.media.imageId': imageId })
        .select('_id').lean();
    if (!product) return null;
    const image = await ProductImage.findOne({ _id: imageId, product: product._id }).lean();
    if (!image) return null;
    return storedImage(image);
}

// Lean reads return BSON Binary; callers send a Buffer. Photos stored before
// re-encoding have no hash or thumbnail: the hash is computed, the thumbnail is the original.
export function storedImage({ bytes, thumb, mime, hash }) {
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer);
    const thumbBuffer = thumb ? (Buffer.isBuffer(thumb) ? thumb : Buffer.from(thumb.buffer)) : null;
    return { mime, bytes: buffer, thumb: thumbBuffer, hash: hash ?? imageHash(buffer) };
}
