// Read-only report of stored product photo sizes, largest first. It sums
// $binarySize on the server, so no photo bytes leave the database.
//
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/image-sizes.js
//
// Prints slug, photo id (or "legacy"), mime, full size and thumbnail size. Never writes.
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { Product } from '../src/models/product.models.js';
import { ProductImage } from '../src/models/product-image.model.js';

const size = field => ({ $cond: [{ $eq: [{ $type: field }, 'binData'] }, { $binarySize: field }, 0] });

export async function imageSizes() {
    const gallery = await ProductImage.aggregate([
        { $lookup: { from: Product.collection.name, localField: 'product', foreignField: '_id', as: 'owner', pipeline: [{ $project: { slug: 1 } }] } },
        { $project: { _id: 0, id: { $toString: '$_id' }, slug: { $first: '$owner.slug' }, mime: 1, bytes: size('$bytes'), thumbBytes: size('$thumb') } }
    ]);
    const legacy = await Product.aggregate([
        { $match: { 'catalogueImage.bytes': { $exists: true } } },
        { $project: { _id: 0, id: { $literal: 'legacy' }, slug: 1, mime: '$catalogueImage.mime',
            bytes: size('$catalogueImage.bytes'), thumbBytes: size('$catalogueImage.thumb') } }
    ]);
    return [...gallery, ...legacy].sort((a, b) => b.bytes - a.bytes);
}

const kib = bytes => `${(bytes / 1024).toFixed(0)} KiB`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const { MAINTENANCE_MONGODB_URI: uri, MAINTENANCE_DB_NAME: dbName } = process.env;
        if (!uri || !dbName) throw new Error('Set MAINTENANCE_MONGODB_URI and MAINTENANCE_DB_NAME');
        await mongoose.connect(uri, { dbName: dbName.trim() });
        const rows = await imageSizes();
        for (const row of rows) {
            console.log([row.slug ?? '(orphan)', row.id, row.mime, kib(row.bytes), row.thumbBytes ? kib(row.thumbBytes) : 'no thumb'].join('\t'));
        }
        const total = rows.reduce((sum, row) => sum + row.bytes, 0);
        console.log(`${rows.length} photos, ${kib(total)} total, ${rows.filter(row => row.bytes > 500 * 1024).length} over 500 KiB`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}
