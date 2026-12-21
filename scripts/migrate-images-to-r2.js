// Copies product gallery photos from MongoDB to Cloudflare R2 and points the
// product at the CDN URL. Run it once after setting STORAGE_PROVIDER=r2.
//
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/migrate-images-to-r2.js                 # dry run
//   ... R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=... R2_PUBLIC_BASE_URL=... \
//       node scripts/migrate-images-to-r2.js --apply                                                          # copy
//   ... node scripts/migrate-images-to-r2.js --apply --delete-source                                         # also free MongoDB
//
// Dry run is the default: it reads MongoDB only, touches no network and writes nothing.
// --apply uploads each photo and its 600 px thumbnail, then downloads both and compares
// their SHA-256 with the MongoDB copy. Only a verified photo is switched over (its
// ProductImage record and its product media entry get the R2 keys). Re-running is safe:
// finished photos are verified again and skipped.
// MongoDB copies are never deleted unless --delete-source is passed, and then only
// after that photo has been verified in R2.
// Not migrated: photos that were never re-encoded (run scripts/reencode-images.js --apply
// first) and the older "catalogue photo" kept on the product itself, which stays in MongoDB.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { config } from '../src/config.js';
import { Product } from '../src/models/product.models.js';
import { ProductImage } from '../src/models/product-image.model.js';
import { createR2Provider } from '../src/services/storage/providers/r2.provider.js';

const buffer = value => (value == null ? null : Buffer.isBuffer(value) ? value : Buffer.from(value.buffer));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function verified(provider, key, expected) {
    const remote = await provider.objects.get(key);
    return !!remote && remote.length === expected.length && sha(remote) === sha(expected);
}

// Returns { scanned, copied, alreadyDone, skipped, failed, sourceDeleted }.
export async function migrateImagesToR2({ apply = false, deleteSource = false, provider = null, report = () => {} } = {}) {
    if (apply && !provider) throw new Error('--apply needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET and R2_PUBLIC_BASE_URL');
    const totals = { scanned: 0, copied: 0, alreadyDone: 0, skipped: 0, failed: 0, sourceDeleted: 0 };
    for await (const image of ProductImage.find({ bytes: { $exists: true } }).lean().cursor()) {
        totals.scanned += 1;
        const label = `gallery ${image._id}`;
        const bytes = buffer(image.bytes);
        const thumb = buffer(image.thumb);
        if (!thumb || !image.hash || image.mime !== 'image/webp') {
            totals.skipped += 1;
            report(`SKIPPED  ${label} (not re-encoded yet: run scripts/reencode-images.js --apply first)`);
            continue;
        }
        const migrated = image.storage?.provider === 'r2';
        if (!apply) {
            if (migrated) totals.alreadyDone += 1; else totals.copied += 1;
            report(`${migrated ? 'ALREADY IN R2' : 'WOULD COPY'}  ${label}  ${bytes.length + thumb.length} bytes${deleteSource ? '  (would then delete the MongoDB copy)' : ''}`);
            continue;
        }
        try {
            const { key, thumbKey } = provider.keysFor({ productId: image.product, imageId: image._id, hash: image.hash });
            const storage = { provider: 'r2', key, thumbKey };
            for (const [objectKey, data, type] of [[key, bytes, image.mime], [thumbKey, thumb, 'image/webp']]) {
                if (!await verified(provider, objectKey, data)) await provider.objects.put(objectKey, data, type);
                if (!await verified(provider, objectKey, data)) throw new Error('verification failed');
            }
            if (!migrated) {
                await ProductImage.updateOne({ _id: image._id }, { $set: { storage } });
                await Product.updateOne({ _id: image.product }, { $set: { 'publicCatalog.media.$[entry].storage': storage } },
                    { arrayFilters: [{ 'entry.imageId': image._id }] });
                totals.copied += 1;
                report(`COPIED  ${label}`);
            } else {
                totals.alreadyDone += 1;
                report(`ALREADY IN R2 (verified)  ${label}`);
            }
            if (deleteSource) {
                await ProductImage.updateOne({ _id: image._id, 'storage.provider': 'r2' }, { $unset: { bytes: 1, thumb: 1 } });
                totals.sourceDeleted += 1;
                report(`DELETED MONGODB COPY  ${label}`);
            }
        } catch (error) {
            totals.failed += 1;
            report(`FAILED  ${label} (${error.message})`);
        }
    }
    return totals;
}

function r2FromEnvironment() {
    const settings = config().storage.r2;
    const complete = Object.values(settings).every(Boolean);
    return complete ? createR2Provider(settings) : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const args = process.argv.slice(2);
        if (args.some(arg => !['--apply', '--delete-source'].includes(arg))) throw new Error('Only --apply and --delete-source are accepted; omit both for a dry run');
        const apply = args.includes('--apply');
        const deleteSource = args.includes('--delete-source');
        if (deleteSource && !apply) throw new Error('--delete-source only works together with --apply');
        const { MAINTENANCE_MONGODB_URI: uri, MAINTENANCE_DB_NAME: dbName } = process.env;
        if (!uri || !dbName) throw new Error('Set MAINTENANCE_MONGODB_URI and MAINTENANCE_DB_NAME');
        await mongoose.connect(uri, { dbName: dbName.trim() });
        const totals = await migrateImagesToR2({ apply, deleteSource, provider: r2FromEnvironment(), report: console.log });
        console.log(`${apply ? 'Applied' : 'Dry run (nothing written)'}: ${JSON.stringify(totals)}`);
        if (totals.failed) process.exitCode = 1;
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}
