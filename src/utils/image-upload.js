import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { config } from '../config.js';

// Decodes the pixels as well as the header: MIME labels and signatures alone
// accept corrupt or truncated files. Decoded size is bounded independently of
// the byte limit. Returns the MIME type, or null for anything unacceptable.
export async function decodedImageMime(bytes) {
    if (!bytes?.length) return null;
    try {
        const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 16000000 });
        const metadata = await image.metadata();
        const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[metadata.format];
        if (!mime || (metadata.pages ?? 1) !== 1) return null;
        await image.stats();
        return mime;
    } catch {
        return null;
    }
}

export const fullImageWidth = 1600;
export const thumbImageWidth = 600;

const encode = (bytes, width) => sharp(bytes, { limitInputPixels: 16000000 })
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();

// Re-encodes a validated upload for the storefront: auto-rotated, at most 1600
// px wide, WebP, plus a 600 px thumbnail and a short content hash that
// versions the image URL.
export async function encodeProductImage(bytes) {
    // One after the other, and the thumbnail from the 1600 px result: decoding a
    // 16 megapixel original twice at once doubles peak memory on a small instance.
    const full = await encode(bytes, fullImageWidth);
    const thumb = await encode(full, thumbImageWidth);
    return { bytes: full, thumb, mime: 'image/webp', hash: imageHash(full) };
}

export const imageHash = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

// Photos in object storage are served from the CDN: the key holds the content
// hash, so that URL never changes for a given photo and needs no ?v=.
function cdnUrl(entry, key) {
    const base = config().storage.r2.publicBaseUrl;
    return entry?.storage?.provider === 'r2' && key && base ? `${base}/${key}` : null;
}

// Internal catalogue photo URLs carry ?v=<hash> once the photo is re-encoded;
// absolute external URLs and photos without a hash stay as stored.
export function versionedUrl(entry) {
    const cdn = cdnUrl(entry, entry?.storage?.key);
    if (cdn) return cdn;
    if (!entry?.version || !entry.url?.startsWith('/api/catalog/products/')) return entry?.url ?? null;
    return `${entry.url}?v=${entry.version}`;
}

export function thumbnailUrl(entry) {
    const cdn = cdnUrl(entry, entry?.storage?.thumbKey);
    if (cdn) return cdn;
    if (!entry?.version || !entry.url?.startsWith('/api/catalog/products/')) return null;
    return `${entry.url}?v=${entry.version}&w=${thumbImageWidth}`;
}
