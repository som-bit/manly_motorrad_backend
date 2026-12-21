// One-off migration: re-encodes stored product photos as WebP (at most 1600 px
// wide), adds the 600 px thumbnail and content hash, and writes the hash to the
// product's media entry so public URLs gain ?v=<hash>.
//
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/reencode-images.js           # dry run
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/reencode-images.js --apply   # writes
//
// Dry run is the default and writes nothing. Re-running is safe: photos that
// are already WebP, within 1600 px, with a thumbnail and hash are skipped. The
// originals are replaced, so take a mongodump of productimages and products first.
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { Product } from '../src/models/product.models.js';
import { ProductImage } from '../src/models/product-image.model.js';
import { encodeProductImage, fullImageWidth } from '../src/utils/image-upload.js';

const buffer = value => Buffer.isBuffer(value) ? value : Buffer.from(value.buffer);

async function isCurrent({ bytes, thumb, hash, mime }) {
    if (mime !== 'image/webp' || !thumb || !hash) return false;
    return (await sharp(buffer(bytes)).metadata()).width <= fullImageWidth;
}

async function convert(stored) {
    try {
        return await encodeProductImage(buffer(stored.bytes));
    } catch {
        return null;
    }
}

// Returns { scanned, converted, skipped, failed, beforeBytes, afterBytes }.
export async function reencodeImages({ apply = false, report = () => {} } = {}) {
    const totals = { scanned: 0, converted: 0, skipped: 0, failed: 0, beforeBytes: 0, afterBytes: 0 };
    const handle = async (label, stored, write, repair) => {
        totals.scanned += 1;
        if (await isCurrent(stored)) {
            totals.skipped += 1;
            // A run that stopped between the two writes left the photo converted but its URL unversioned.
            if (apply) await repair(stored.hash);
            return;
        }
        const encoded = await convert(stored);
        if (!encoded) { totals.failed += 1; report(`FAILED  ${label} (could not decode)`); return; }
        const before = buffer(stored.bytes).length;
        totals.converted += 1;
        totals.beforeBytes += before;
        totals.afterBytes += encoded.bytes.length;
        report(`${apply ? 'UPDATED' : 'WOULD UPDATE'}  ${label}  ${before} -> ${encoded.bytes.length} bytes`);
        if (apply) await write(encoded);
    };

    for await (const image of ProductImage.find({ 'storage.provider': { $ne: 'r2' }, bytes: { $exists: true } }).lean().cursor()) {
        const setVersion = hash => Product.updateOne({ _id: image.product },
            { $set: { 'publicCatalog.media.$[entry].version': hash } }, { arrayFilters: [{ 'entry.imageId': image._id, 'entry.version': { $ne: hash } }] });
        await handle(`gallery ${image._id}`, image, async encoded => {
            await ProductImage.updateOne({ _id: image._id },
                { $set: { bytes: encoded.bytes, thumb: encoded.thumb, hash: encoded.hash, mime: encoded.mime } });
            await setVersion(encoded.hash);
        }, setVersion);
    }
    const legacy = Product.find({ 'catalogueImage.bytes': { $exists: true } }).select('slug +catalogueImage').lean().cursor();
    for await (const product of legacy) {
        const setVersion = hash => Product.updateOne({ _id: product._id }, { $set: { 'publicCatalog.media.$[entry].version': hash } },
            { arrayFilters: [{ 'entry.imageId': null, 'entry.version': { $ne: hash } }] });
        await handle(`legacy ${product.slug}`, product.catalogueImage, async encoded => {
            await Product.updateOne({ _id: product._id }, { $set: { catalogueImage: {
                bytes: encoded.bytes, thumb: encoded.thumb, hash: encoded.hash, mime: encoded.mime } } });
            await setVersion(encoded.hash);
        }, setVersion);
    }
    return totals;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const args = process.argv.slice(2);
        if (args.some(arg => arg !== '--apply')) throw new Error('Only --apply is accepted; omit it for a dry run');
        const { MAINTENANCE_MONGODB_URI: uri, MAINTENANCE_DB_NAME: dbName } = process.env;
        if (!uri || !dbName) throw new Error('Set MAINTENANCE_MONGODB_URI and MAINTENANCE_DB_NAME');
        const apply = args.includes('--apply');
        await mongoose.connect(uri, { dbName: dbName.trim() });
        const totals = await reencodeImages({ apply, report: console.log });
        console.log(`${apply ? 'Applied' : 'Dry run (nothing written)'}: ${JSON.stringify(totals)}`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}
