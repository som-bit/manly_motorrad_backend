import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { backupDatabase } from '../scripts/backup-db.js';
import { restoreDatabase } from '../scripts/restore-db.js';

test('backup writes every collection exactly, and restore is a dry run by default and refuses non-empty targets', async () => {
    const mongo = await MongoMemoryServer.create();
    const folder = await mkdtemp(path.join(os.tmpdir(), 'manly-backup-'));
    try {
        await mongoose.connect(mongo.getUri(), { dbName: 'source_db' });
        const source = mongoose.connection.db;
        const id = new mongoose.Types.ObjectId();
        await source.collection('products').insertMany([
            { _id: id, name: 'Panel', price: 1250, createdAt: new Date('2026-01-02T03:04:05.678Z'), bytes: Buffer.from([0, 1, 2, 255]), nested: { ref: id, big: 12345678901234n } },
            { _id: new mongoose.Types.ObjectId(), name: 'Cover', price: 99.5, tags: ['a', 'b'], missing: null }
        ]);
        await source.collection('products').createIndex({ name: 1 }, { unique: true, name: 'name_unique' });
        await source.collection('empty').insertOne({ x: 1 });
        await source.collection('empty').deleteMany({});

        const { directory, manifest } = await backupDatabase(source, { out: folder, now: new Date('2026-05-06T07:08:09Z') });
        assert.match(path.basename(directory), /^source_db-2026-05-06-070809$/);
        assert.deepEqual(Object.fromEntries(Object.entries(manifest.collections).map(([name, value]) => [name, value.count])), { empty: 0, products: 2 });
        assert.match(await readFile(path.join(directory, 'products.jsonl'), 'utf8'), /\$oid/);

        const target = mongoose.connection.client.db('restore_db');
        const dry = await restoreDatabase(target, directory, { report: () => {} });
        assert.deepEqual(dry.problems, []);
        assert.equal(await target.collection('products').countDocuments({}), 0, 'a dry run writes nothing');

        const applied = await restoreDatabase(target, directory, { apply: true, report: () => {} });
        assert.equal(applied.restored, 2);
        assert.deepEqual(await target.collection('products').find({}).sort({ name: 1 }).toArray(), await source.collection('products').find({}).sort({ name: 1 }).toArray());
        assert.ok((await target.collection('products').indexes()).some(index => index.name === 'name_unique' && index.unique));

        const again = await restoreDatabase(target, directory, { apply: true, report: () => {} });
        assert.match(again.problems[0], /target already holds 2 documents/);
        assert.equal(await target.collection('products').countDocuments({}), 2, 'a non-empty target is left alone');
        const replaced = await restoreDatabase(target, directory, { apply: true, replace: true, report: () => {} });
        assert.deepEqual(replaced.problems, []);
        assert.equal(await target.collection('products').countDocuments({}), 2);

        await appendFile(path.join(directory, 'products.jsonl'), '{"tampered":true}\n');
        const fresh = mongoose.connection.client.db('restore_checked_db');
        const tampered = await restoreDatabase(fresh, directory, { apply: true, report: () => {} });
        assert.match(tampered.problems[0], /does not match the manifest checksum/);
        assert.equal(await fresh.collection('products').countDocuments({}), 0, 'a failed check restores nothing');
    } finally {
        await mongoose.disconnect();
        await mongo.stop();
        await rm(folder, { recursive: true, force: true });
    }
});
