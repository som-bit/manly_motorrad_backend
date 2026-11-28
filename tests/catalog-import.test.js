import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { importCatalog, validateCatalogManifest } from '../scripts/import-catalog.js';

function reviewPart() {
    return {
        slug: 'staging-side-panels', category: 'Side panels', stock: 0,
        publicCatalog: {
            name: 'Staging side panels',
            media: [{ url: 'https://example.test/panels.jpg', alt: 'Side panels', credit: { name: 'Workshop' } }],
            price: null, availability: 'made_to_order',
            leadTime: { minDays: 7, maxDays: 14 }
        }
    };
}

test('catalogue dry run validates the whole file without MongoDB', async () => {
    assert.equal(mongoose.connection.readyState, 0);
    const part = reviewPart();
    await validateCatalogManifest([part]);
    await assert.rejects(validateCatalogManifest([part, part]), /duplicate slug/);
    await assert.rejects(validateCatalogManifest([{ ...part, stock: -1 }]), /nonnegative whole stock/);
    part.publicCatalog.media[0].url = '/panels.jpg';
    await assert.rejects(validateCatalogManifest([part]), /HTTPS media/);
    assert.equal(mongoose.connection.readyState, 0);
});

test('staging catalogue import is retryable and visible over the public API', async () => {
    const part = reviewPart();
    const mongo = await MongoMemoryServer.create();
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        const get = path => fetch(origin + path);
        assert.equal((await get('/healthz')).status, 200);
        assert.equal((await get('/readyz')).status, 503);
        await mongoose.connect(mongo.getUri(), { dbName: 'catalog_import_test' });
        assert.equal((await get('/readyz')).status, 200);
        assert.deepEqual(await importCatalog([part]), { created: 1, skipped: 0 });
        assert.deepEqual(await importCatalog([part]), { created: 0, skipped: 1 });
        await assert.rejects(importCatalog([{
            ...part, publicCatalog: { ...part.publicCatalog, name: 'A conflicting change' }
        }]), /Existing product differs/);
        const list = await get('/api/catalog/products');
        assert.equal(list.status, 200);
        assert.deepEqual((await list.json()).data.products.map(product => product.slug), [part.slug]);
        const detail = await get('/api/catalog/products/' + part.slug);
        assert.equal(detail.status, 200);
        const { data } = await detail.json();
        assert.equal(data.name, part.publicCatalog.name);
        assert.equal(data.category.name, part.category);
        assert.equal(data.availability, 'made_to_order');
        assert.equal(data.price, null);
        assert.equal(Object.hasOwn(data, 'stock'), false);
    } finally {
        await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
    }
});
