import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { ProductImage } from '../../models/product-image.model.js';
import { activeStorage, storageProvider } from '../../container.js';
import { config } from '../../config.js';
import { errorKind, log } from '../../utils/logger.js';
import { imageHash } from '../../utils/image-upload.js';
import { createImageCache } from './image-cache.js';

// Where product photos are written and read. Each ProductImage records the
// provider that holds it (none recorded means MongoDB), so changing
// STORAGE_PROVIDER affects only new uploads and nothing already stored breaks.

let cache = null;
export function imageCache() {
    const maxBytes = config().storage.cacheBytes;
    if (cache?.maxBytes !== maxBytes) cache = { maxBytes, store: createImageCache({ maxBytes }) };
    return cache.store;
}

const buffer = value => (value == null ? null : Buffer.isBuffer(value) ? value : Buffer.from(value.buffer));

// Writes an encoded photo to the active provider and records it.
// Returns the storage descriptor for the product's media entry (undefined when the photo is in MongoDB).
export async function saveImage({ productId, imageId, encoded }) {
    const provider = activeStorage();
    const { fields, storage } = await provider.store({ productId, imageId, encoded });
    try {
        await ProductImage.create({ _id: imageId, product: productId, mime: encoded.mime, hash: encoded.hash, storage, ...fields });
    } catch (error) {
        await provider.discard({ storage }).catch(() => {});
        throw error;
    }
    return storage?.provider === 'r2' ? storage : undefined;
}

// Deletes a photo and, when it lives outside MongoDB, its stored objects.
export async function removeImage({ productId, imageId }) {
    const record = await ProductImage.findOneAndDelete({ _id: imageId, product: productId }).select('storage').lean();
    imageCache().forget(`${imageId}:`);
    if (!record?.storage) return;
    try {
        await storageProvider(record.storage.provider).discard(record);
    } catch (error) {
        log('warn', 'storage.discard_failed', { provider: record.storage.provider, kind: errorKind(error) });
    }
}

// Loads only the bytes the request needs: the thumbnail or the full photo,
// never both, and none for a photo that lives in R2 (it is redirected). Photos
// stored before re-encoding have no thumbnail, so they fall back to the full bytes.
async function loadRecord(imageId, productId, thumbnail) {
    const field = thumbnail ? 'thumb' : 'bytes';
    const [record] = await ProductImage.aggregate([
        { $match: { _id: new mongoose.Types.ObjectId(imageId), product: productId } },
        { $project: { mime: 1, hash: 1, storage: 1, [field]: { $cond: [{ $eq: ['$storage.provider', 'r2'] }, '$$REMOVE', `$${field}`] } } }
    ]);
    if (record && !record.storage && thumbnail && !record.thumb) {
        return ProductImage.findOne({ _id: imageId, product: productId }).select('mime hash bytes').lean();
    }
    return record;
}

// A photo ready to send: { redirectUrl } for photos on a CDN, otherwise
// { image: { mime, bytes, thumb, hash } }; null when there is no such photo.
// timing reports database milliseconds and whether the cache answered.
export async function readImage(imageId, productId, { thumbnail }) {
    const started = performance.now();
    const cacheKey = `${imageId}:${thumbnail ? 'thumb' : 'full'}`;
    const cached = imageCache().get(cacheKey);
    if (cached) return { image: cached, timing: { cache: 'hit', dbMs: 0 } };
    const record = await loadRecord(imageId, productId, thumbnail);
    const dbMs = performance.now() - started;
    if (!record) return null;
    const timing = { cache: 'miss', dbMs };
    const storage = record.storage;
    if (storage && storage.provider !== 'mongo') {
        const provider = storageProvider(storage.provider);
        const url = provider.publicUrl(storage, { thumbnail });
        if (url) return { redirectUrl: url, timing };
        // No public URL (the R2 settings were removed): use the MongoDB copy while one is kept.
        const kept = await ProductImage.findOne({ _id: imageId }).select(thumbnail ? 'thumb' : 'bytes').lean();
        const copy = kept?.[thumbnail ? 'thumb' : 'bytes'];
        if (!copy) {
            const fetched = await provider.fetch(record, { thumbnail });
            if (!fetched) return null;
            return { image: { mime: fetched.mime, bytes: fetched.bytes, thumb: thumbnail ? fetched.bytes : null, hash: record.hash }, timing };
        }
        Object.assign(record, { [thumbnail ? 'thumb' : 'bytes']: copy });
    }
    const bytes = buffer(record.bytes);
    const thumb = buffer(record.thumb);
    const image = { mime: record.mime, bytes, thumb, hash: record.hash ?? imageHash(bytes ?? thumb) };
    imageCache().set(cacheKey, image, (bytes ?? thumb).length);
    return { image, timing };
}
