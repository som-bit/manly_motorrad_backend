import sharp from 'sharp';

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
