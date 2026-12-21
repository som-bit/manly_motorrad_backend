// Restores a folder written by scripts/backup-db.js into a database.
//
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/restore-db.js --from backups/<folder>            # dry run
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/restore-db.js --from backups/<folder> --apply    # restore
//
// Dry run is the default and writes nothing: it checks every file against the
// manifest (SHA-256 and document counts) and says what each collection would receive.
// --apply inserts into collections that are empty or missing and recreates their
// indexes. A collection that already holds documents is NOT touched and makes the
// run exit 1, unless --replace is passed, which empties that collection first.
// Point it at a new database to rehearse a restore; never run --replace against live data
// without a fresh backup of what is there.
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { sha256File } from './backup-db.js';

const { EJSON } = mongoose.mongo.BSON;

async function* documents(file) {
    for await (const line of readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
        if (line.trim()) yield EJSON.parse(line, { relaxed: false });
    }
}

// Returns { collections: { name: { backup, existing, action } }, problems: [..], restored }.
export async function restoreDatabase(db, directory, { apply = false, replace = false, report = () => {} } = {}) {
    const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
    const result = { collections: {}, problems: [], restored: 0 };
    for (const [name, expected] of Object.entries(manifest.collections)) {
        const file = path.join(directory, `${name}.jsonl`);
        let actual = null;
        try {
            actual = await sha256File(file);
        } catch {
            result.problems.push(`${name}: file is missing`);
        }
        if (actual && actual !== expected.sha256) result.problems.push(`${name}: file does not match the manifest checksum`);
        const existing = await db.collection(name).countDocuments({});
        const action = existing === 0 || replace ? 'restore' : 'skip (target not empty)';
        if (existing > 0 && !replace) result.problems.push(`${name}: target already holds ${existing} documents (use --replace to empty it first)`);
        result.collections[name] = { backup: expected.count, existing, action };
        report(`${apply ? '' : 'WOULD '}${action.toUpperCase()}  ${name}  ${expected.count} documents (target has ${existing})`);
    }
    if (!apply || result.problems.length) return result;
    for (const [name, expected] of Object.entries(manifest.collections)) {
        const collection = db.collection(name);
        if (replace) await collection.deleteMany({});
        let batch = [], count = 0;
        for await (const document of documents(path.join(directory, `${name}.jsonl`))) {
            batch.push(document);
            if (batch.length === 500) { await collection.insertMany(batch, { ordered: false }); count += batch.length; batch = []; }
        }
        if (batch.length) { await collection.insertMany(batch, { ordered: false }); count += batch.length; }
        if (count !== expected.count) result.problems.push(`${name}: restored ${count} of ${expected.count}`);
        const indexes = JSON.parse(await readFile(path.join(directory, `${name}.indexes.json`), 'utf8')).filter(index => index.name !== '_id_');
        for (const { key, v: _version, ns: _ns, ...options } of indexes) await collection.createIndex(key, options);
        result.restored += count;
    }
    return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const args = process.argv.slice(2);
        const fromIndex = args.indexOf('--from');
        const from = fromIndex === -1 ? null : args[fromIndex + 1];
        const flags = args.filter((arg, index) => index !== fromIndex && index !== fromIndex + 1);
        if (!from || flags.some(flag => !['--apply', '--replace'].includes(flag))) throw new Error('Usage: restore-db.js --from <backup folder> [--apply] [--replace]');
        if (flags.includes('--replace') && !flags.includes('--apply')) throw new Error('--replace only works together with --apply');
        const { MAINTENANCE_MONGODB_URI: uri, MAINTENANCE_DB_NAME: dbName } = process.env;
        if (!uri || !dbName) throw new Error('Set MAINTENANCE_MONGODB_URI and MAINTENANCE_DB_NAME');
        const apply = flags.includes('--apply');
        await mongoose.connect(uri, { dbName: dbName.trim() });
        const result = await restoreDatabase(mongoose.connection.db, path.resolve(from), { apply, replace: flags.includes('--replace'), report: console.log });
        for (const problem of result.problems) console.error(`PROBLEM  ${problem}`);
        console.log(apply && !result.problems.length ? `Restored ${result.restored} documents` : apply ? 'Nothing restored' : 'Dry run (nothing written)');
        if (result.problems.length) process.exitCode = 1;
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}
