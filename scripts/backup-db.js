// Exports every collection of a database to a dated folder (a mongodump-style
// backup in plain JavaScript, because mongodump is not always installed).
//
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/backup-db.js [--out backups]
//
// Writes <out>/<db>-<YYYY-MM-DD-HHMMSS>/ with, per collection, <name>.jsonl (one
// canonical Extended JSON document per line, so ObjectIds, dates and photo bytes
// survive exactly), <name>.indexes.json, and manifest.json (document counts and
// SHA-256 of each file). Read-only on the database. The folder holds customer data:
// keep it private, off the repository (backups/ is gitignored) and encrypted at rest.
// On Atlas, the cluster's own continuous backup is the primary safety net; this
// export is the portable copy you can read and restore anywhere.
// Restore with scripts/restore-db.js.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

const { EJSON } = mongoose.mongo.BSON;

export const sha256File = file => new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
});

const stamp = date => date.toISOString().replace(/\.\d+Z$/, '').replace('T', '-').replaceAll(':', '').replace(/-(\d{6})$/, '-$1');

// Returns { directory, manifest }.
export async function backupDatabase(db, { out = 'backups', name, now = new Date() } = {}) {
    const directory = path.resolve(out, `${name ?? db.databaseName}-${stamp(now)}`);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const manifest = { database: name ?? db.databaseName, createdAt: now.toISOString(), collections: {} };
    const collections = (await db.listCollections({ type: 'collection' }).toArray()).map(entry => entry.name).filter(entry => !entry.startsWith('system.')).sort();
    for (const collection of collections) {
        const file = path.join(directory, `${collection}.jsonl`);
        const stream = createWriteStream(file, { mode: 0o600 });
        let count = 0;
        for await (const document of db.collection(collection).find({})) {
            if (!stream.write(`${EJSON.stringify(document, { relaxed: false })}\n`)) await once(stream, 'drain');
            count += 1;
        }
        stream.end();
        await once(stream, 'finish');
        const indexes = await db.collection(collection).indexes();
        await writeFile(path.join(directory, `${collection}.indexes.json`), JSON.stringify(indexes, null, 2), { mode: 0o600 });
        manifest.collections[collection] = { count, sha256: await sha256File(file) };
    }
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    return { directory, manifest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const args = process.argv.slice(2);
        const outIndex = args.indexOf('--out');
        const out = outIndex === -1 ? 'backups' : args[outIndex + 1];
        if (!out || args.some((arg, index) => arg !== '--out' && index !== outIndex + 1)) throw new Error('Only --out <folder> is accepted');
        const { MAINTENANCE_MONGODB_URI: uri, MAINTENANCE_DB_NAME: dbName } = process.env;
        if (!uri || !dbName) throw new Error('Set MAINTENANCE_MONGODB_URI and MAINTENANCE_DB_NAME');
        await mongoose.connect(uri, { dbName: dbName.trim() });
        const { directory, manifest } = await backupDatabase(mongoose.connection.db, { out });
        for (const [name, { count }] of Object.entries(manifest.collections)) console.log(`${name}\t${count}`);
        console.log(`Backed up ${Object.keys(manifest.collections).length} collections to ${directory}`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}
