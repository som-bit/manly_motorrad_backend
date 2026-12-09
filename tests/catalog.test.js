import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { Product } from '../src/models/product.models.js';
import { Categories } from '../src/models/categories.model.js';
import { seedCatalogFixtures } from './helpers/catalog-fixtures.js';

test('public catalogue through real HTTP and isolated MongoDB', async t => {
    const mongo = await MongoMemoryServer.create();
    let server;
    const oldOrigins = process.env.STOREFRONT_ORIGINS;
    const oldCorsOrigin = process.env.CORS_ORIGIN;
    process.env.CORS_ORIGIN = 'https://existing-catalogue.example';
    process.env.STOREFRONT_ORIGINS = 'http://localhost:3000';
    try {
        await mongoose.connect(mongo.getUri(), { dbName: 'catalog_m1_test' });
        await Product.init();
        const { category, otherCategory, demo } = await seedCatalogFixtures();
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        const request = async (path, options) => {
            const response = await fetch(origin + path, options);
            return { status: response.status, body: await response.json() };
        };
        const list = query => request('/api/catalog/products' + (query || ''));

        await t.test('public catalogue retains its existing independent CORS policy', async () => {
            const response = await fetch(origin + '/api/catalog/products', {
                headers: { Origin: 'https://existing-catalogue.example' }
            });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('access-control-allow-origin'), 'https://existing-catalogue.example');
            assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
            await response.json();
        });
        await t.test('guest list, allowlist, published-only totals and distinct option counts', async () => {
            const { status, body } = await list();
            assert.equal(status, 200);
            assert.equal(body.statusCode, 200);
            assert.equal(body.success, true);
            assert.deepEqual(body.data.pagination, { page: 1, limit: 12, total: 2, totalPages: 1 });
            assert.deepEqual(body.data.products.map(p => p.slug), ['carbon-cafe-racer-side-panels', 'unknown-details']);
            assert.deepEqual(body.data.filters.models, [{ key: 'demo-model', name: 'Demo model', count: 1 }]);
            assert.equal(body.data.filters.categories.length, 2);
            assert.equal(body.data.filters.categories.find(c => c.id === String(category._id)).count, 1);
            assert.doesNotMatch(JSON.stringify(body), /PRIVATE_SENTINEL|manufacturingCost|internalNotes|private\.jpg|private-model|Internal product name/);
            assert.deepEqual(Object.keys(body.data.products[0]).sort(), ['slug', 'name', 'category', 'media', 'price', 'availability', 'leadTime', 'featured'].sort());
        });
        await t.test('guest detail includes credited media and explicit unknown fitment; zero stock stays public', async () => {
            const { status, body } = await request('/api/catalog/products/carbon-cafe-racer-side-panels');
            assert.equal(status, 200);
            assert.equal(body.data.availability, 'made_to_order');
            assert.equal((await Product.findById(demo._id)).stock, 0);
            assert.equal(body.data.fitment.entries[0].years, null);
            assert.equal(body.data.fitment.entries[0].variant, null);
            assert.equal(body.data.media[0].credit.name, 'Demo contributor');
            assert.equal(body.data.installationNotes, 'Synthetic installation note.');
            assert.deepEqual(body.data.price, { amount: 100, currency: 'INR' });
            assert.equal(body.data.leadTime.maxDays, 14);
            assert.doesNotMatch(JSON.stringify(body), /PRIVATE_SENTINEL|manufacturingCost|internalNotes|stock|reviews/);
            const unknown = (await request('/api/catalog/products/unknown-details')).body.data;
            assert.deepEqual(unknown.fitment, { status: 'unknown', entries: [], notes: null });
            assert.equal(unknown.price, null);
            assert.equal(unknown.availability, null);
            assert.equal(unknown.leadTime, null);
        });
        await t.test('combined, empty and individual filters; global options stay stable', async () => {
            for (const query of [`?model=demo-model&category=${category._id}`, '?model=demo-model', `?category=${category._id}`]) {
                const { body } = await list(query);
                assert.equal(body.data.pagination.total, 1);
                assert.equal(body.data.products[0].slug, demo.slug);
            }
            for (const query of [`?model=demo-model&category=${otherCategory._id}`, '?model=unknown-model', '?category=000000000000000000000000']) {
                const { status, body } = await list(query);
                assert.equal(status, 200);
                assert.deepEqual(body.data.products, []);
                assert.equal(body.data.pagination.total, 0);
                assert.equal(body.data.pagination.totalPages, 0);
                assert.equal(body.data.filters.models[0].count, 1);
            }
        });
        await t.test('pagination is stable and validates malformed queries', async () => {
            const first = (await list('?limit=1')).body.data;
            const second = (await list('?limit=1&page=2')).body.data;
            assert.equal(first.pagination.totalPages, 2);
            assert.notEqual(first.products[0].slug, second.products[0].slug);
            assert.deepEqual((await list('?page=3&limit=1')).body.data.products, []);
            for (const query of ['?page=0', '?page=1.5', '?limit=101', '?limit=0', '?category=bad', '?model=Bad', '?page=1&page=2', '?model[x]=x', '?sortBy=name', '?page=9007199254740991&limit=100']) {
                const { status, body } = await list(query);
                assert.equal(status, 400, query);
                assert.equal(body.success, false);
                assert.ok(body.errors.length);
            }
            assert.equal((await request('/api/catalog/products/Bad_Slug')).status, 400);
        });
        await t.test('q searches names and descriptions literally; sort orders by price and newest with stable paging', async () => {
            const guard = (slug, name, amount, createdAt) => ({
                name: 'Internal', slug, category: category._id, price: amount, stock: 1, availability: true, images: [],
                publicationState: 'published', createdAt, updatedAt: createdAt,
                publicCatalog: { name, category: category._id, description: null, availability: 'in_stock', media: [], price: { amount, currency: 'INR' } }
            });
            const { insertedIds } = await Product.collection.insertMany([
                guard('alpha-guard', 'Alpha Guard', 300, new Date('2020-01-01T00:00:00Z')),
                guard('gamma-guard', 'Gamma Guard', 300, new Date('2021-01-01T00:00:00Z')),
                guard('beta-guard', 'Beta Guard', 150, new Date(Date.now() + 86_400_000)),
                { ...guard('draft-guard', 'Draft Guard', 1, new Date()), publicationState: 'draft' }
            ]);
            try {
                const slugs = async query => (await list(query)).body.data.products.map(p => p.slug);
                const all = ['alpha-guard', 'beta-guard', 'carbon-cafe-racer-side-panels', 'gamma-guard', 'unknown-details'];
                assert.deepEqual(await slugs(''), all);
                assert.deepEqual(await slugs('?sort=featured'), all);
                assert.deepEqual(await slugs('?sort=price_asc'),
                    ['carbon-cafe-racer-side-panels', 'beta-guard', 'alpha-guard', 'gamma-guard', 'unknown-details']);
                assert.deepEqual(await slugs('?sort=price_desc'),
                    ['alpha-guard', 'gamma-guard', 'beta-guard', 'carbon-cafe-racer-side-panels', 'unknown-details']);
                assert.deepEqual((await slugs('?sort=newest')).filter(slug => slug.endsWith('-guard')), ['beta-guard', 'gamma-guard', 'alpha-guard']);
                assert.equal((await slugs('?sort=newest'))[0], 'beta-guard');

                for (const sort of ['featured', 'price_asc', 'price_desc', 'newest']) {
                    const walked = [];
                    for (let page = 1; page <= 5; page++) walked.push(...await slugs(`?sort=${sort}&limit=1&page=${page}`));
                    assert.deepEqual(walked, await slugs(`?sort=${sort}`), sort);
                }

                const search = await list('?q=GUARD&sort=price_asc');
                assert.deepEqual(search.body.data.products.map(p => p.slug), ['beta-guard', 'alpha-guard', 'gamma-guard']);
                assert.deepEqual(search.body.data.pagination, { page: 1, limit: 12, total: 3, totalPages: 1 });
                assert.equal(search.body.data.filters.categories.length, 2, 'facets stay global');
                assert.deepEqual(await slugs('?q=guard&sort=price_asc&limit=2&page=2'), ['gamma-guard']);
                assert.deepEqual(await slugs('?q=%20synthetic%20DEMO%20part%20'), ['carbon-cafe-racer-side-panels']);
                assert.deepEqual(await slugs(`?q=guard&category=${otherCategory._id}`), []);
                assert.deepEqual(await slugs('?q=guard&model=demo-model'), []);
                for (const literal of ['.*', '(', 'a+b', '[guard]', '\\']) {
                    const { status, body } = await list(`?q=${encodeURIComponent(literal)}`);
                    assert.equal(status, 200, literal);
                    assert.deepEqual(body.data.products, [], literal);
                }
                assert.deepEqual(await slugs('?q=draft'), []);
                assert.doesNotMatch(JSON.stringify((await list("?sort=price_asc")).body), /Internal|PRIVATE_SENTINEL|"stock"|"unpriced"|catalogueImage|"_id"/);
                for (const query of ['?q=', '?q=%20%20', `?q=${'x'.repeat(101)}`, '?sort=cheapest', '?sort=price_asc&sort=newest', '?q=a&q=b', '?sort[x]=1']) {
                    const { status, body } = await list(query);
                    assert.equal(status, 400, query);
                    assert.equal(body.message, 'Invalid catalogue query');
                }
            } finally {
                await Product.collection.deleteMany({ _id: { $in: Object.values(insertedIds) } });
            }
        });
        await t.test('private and unknown slugs have indistinguishable 404s', async () => {
            const missing = await request('/api/catalog/products/missing-part');
            assert.equal(missing.status, 404);
            for (const slug of ['draft-part', 'unpublished-part', 'archived-part', 'legacy-part']) {
                assert.deepEqual(await request('/api/catalog/products/' + slug), missing);
            }
        });
        await t.test('existing list and owner writes retain guest and role protection', async () => {
            assert.equal((await request('/api/owner/products')).status, 401);
            const headers = { Origin: 'http://localhost:3000', 'X-Requested-With': 'manly-storefront' };
            const registration = await fetch(origin + '/api/users/register', {
                method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'catalog-customer', fullname: 'Catalogue customer',
                    email: 'catalog@example.com', password: 'catalog-password' })
            });
            assert.equal(registration.status, 201);
            const cookie = registration.headers.getSetCookie()[0].split(';')[0];
            assert.equal((await request('/api/owner/products', { headers: { Cookie: cookie } })).status, 403);
            for (const [path, method] of [
                ['/api/products/publish', 'POST'], ['/api/products/delete/' + demo._id, 'DELETE'],
                ['/api/owner/products/' + demo._id, 'PATCH'], ['/api/owner/products/' + demo._id, 'DELETE']
            ]) {
                assert.equal((await request(path, { method, headers })).status, 401);
                assert.equal((await request(path, { method, headers: { ...headers, Cookie: cookie } })).status, 403);
            }
            assert.ok(await Product.findById(demo._id));
        });
        await t.test('slugs remain stable, unique, and publication requires approved content', async () => {
            demo.slug = 'renamed-part';
            demo.name = 'Renamed private title';
            await demo.save();
            assert.equal((await Product.findById(demo._id)).slug, 'carbon-cafe-racer-side-panels');
            const base = { name: 'Test', category: category._id, price: 0, stock: 0 };
            await assert.rejects(Product.create({ ...base, slug: demo.slug }), e => e.code === 11000);
            await assert.rejects(Product.create({ ...base, publicationState: 'published' }), e =>
                e.name === 'ValidationError' && e.errors.slug && e.errors['publicCatalog.name'] ? true : false);
            assert.equal(new Product(base).publicationState, 'draft');
        });
        await t.test('deleted public categories serialize as null and disappear from options', async () => {
            await Categories.deleteOne({ _id: otherCategory._id });
            const detail = await request('/api/catalog/products/unknown-details');
            assert.equal(detail.status, 200);
            assert.equal(detail.body.data.category, null);
            const { body } = await list();
            assert.equal(body.data.pagination.total, 2);
            assert.equal(body.data.filters.categories.length, 1);
        });
    } finally {
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
        if (oldCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
        else process.env.CORS_ORIGIN = oldCorsOrigin;
        if (oldOrigins === undefined) delete process.env.STOREFRONT_ORIGINS;
        else process.env.STOREFRONT_ORIGINS = oldOrigins;
    }
});
