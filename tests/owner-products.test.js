import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { Categories } from '../src/models/categories.model.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { setRazorpayClientForTests } from '../src/services/payments/providers/razorpay.provider.js';
import { provisionOwner } from '../scripts/provision-owner.js';
import { fakeRazorpay } from './helpers/razorpay-fake.js';

const env = {
    NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json',
    RAZORPAY_KEY_ID: 'rzp_test_fixture', RAZORPAY_KEY_SECRET: 'fixture-key-secret-value',
    CHECKOUT_SERVICEABLE_PINCODES: 'ALL_INDIA', CHECKOUT_FLAT_SHIPPING_PAISE: '0', CHECKOUT_PRICE_MODE: 'final_inr'
};

test('owner product edit, publication, price, stock and archive', async t => {
    const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    const keys = [...Object.keys(env), 'STOREFRONT_ORIGINS'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const logged = [];
    const consoleLog = console.log, consoleError = console.error;
    let server;
    try {
        Object.assign(process.env, env);
        console.log = (...args) => logged.push(args.join(' '));
        console.error = (...args) => logged.push(args.join(' '));
        setRazorpayClientForTests(fakeRazorpay());
        await mongoose.connect(mongo.getUri(), { dbName: 'owner_products_test' });

        const password = 'Owner-products-fixture-2026';
        const owner = await User.create({ username: 'product-owner', fullname: 'Product Owner', email: 'product-owner@example.test', password });
        await User.create({ username: 'product-rider', fullname: 'Product Rider', email: 'product-rider@example.test', password });
        await provisionOwner(String(owner._id));
        const category = await Categories.create({ name: 'Side panels' });
        const catalog = (name, extra = {}) => ({
            name, category: category._id, availability: 'in_stock', price: { amount: 1000, currency: 'INR' },
            media: [{ url: '/api/catalog/products/x/image', alt: 'Photo', credit: { name: 'Manly Motorrad' } }], ...extra
        });
        const panel = await Product.create({
            name: 'Carbon panel', category: category._id, price: 1000, stock: 5, slug: 'carbon-panel',
            publicationState: 'published', publicCatalog: catalog('Carbon panel')
        });
        const draft = await Product.create({
            name: 'Draft cowl', category: category._id, price: 500, stock: 0, slug: 'draft-cowl',
            publicationState: 'draft', publicCatalog: catalog('Draft cowl', { availability: 'made_to_order' })
        });
        const { insertedId: legacyId } = await Product.collection.insertOne({
            name: 'Legacy (part)', category: category._id, price: 1, stock: 0, images: [], createdAt: new Date(0), updatedAt: new Date(0)
        });
        const panelId = String(panel._id);

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;

        const request = async (path, { method = 'GET', body, cookie, headers = {}, csrf = true } = {}) => {
            const h = { ...headers };
            if (method !== 'GET' && csrf) Object.assign(h, { Origin: origin, 'X-Requested-With': 'manly-storefront' });
            if (body !== undefined) h['Content-Type'] = 'application/json';
            if (cookie) h.Cookie = cookie;
            const response = await fetch(origin + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
            return { status: response.status, headers: response.headers, body: await response.json() };
        };
        const login = async loginField => {
            const response = await request('/api/users/login', { method: 'POST', body: { loginField, password } });
            assert.equal(response.status, 200);
            return response.headers.getSetCookie()[0].split(';')[0];
        };
        const ownerCookie = await login('product-owner');
        const rider = await login('product-rider');
        const product = path => `/api/owner/products/${panelId}${path}`;
        const edit = (body, cookie = ownerCookie) => request(product(''), { method: 'PATCH', cookie, body });
        const current = async () => (await request(product(''), { cookie: ownerCookie })).body.data.product;
        const catalogDetail = () => request('/api/catalog/products/carbon-panel');
        const catalogSlugs = async () => (await request('/api/catalog/products')).body.data.products.map(item => item.slug);
        const riderCart = async () => (await request('/api/users/me/cart', { cookie: rider })).body.data.items
            .map(item => [item.product.slug, item.status, item.reason]);

        await t.test('owner routes require an owner session and CSRF markers', async () => {
            assert.equal((await request('/api/owner/products')).status, 401);
            assert.equal((await request('/api/owner/products', { cookie: rider })).status, 403);
            assert.equal((await request(product(''), { cookie: rider })).status, 403);
            assert.equal((await edit({ name: 'x', expectedUpdatedAt: new Date().toISOString() }, rider)).status, 403);
            assert.equal((await request(product(''), { method: 'PATCH', cookie: ownerCookie, csrf: false, body: { name: 'x' } })).status, 403);
            assert.equal((await request(product(''), { method: 'DELETE' })).status, 401);
            assert.equal((await request(product('/price'), { method: 'PATCH', cookie: rider, body: { amount: 1, expectedAmount: 1000 } })).status, 403);
            assert.equal((await request(product('/publication'), { method: 'PATCH', cookie: rider, body: { state: 'unpublished' } })).status, 403);
            assert.equal((await Product.findById(panelId).lean()).publicationState, 'published');
        });

        await t.test('owner list covers every state with search and paging', async () => {
            const all = await request('/api/owner/products', { cookie: ownerCookie });
            assert.equal(all.status, 200);
            assert.equal(all.headers.get('cache-control'), 'no-store');
            assert.equal(all.body.data.products.length, 3);
            assert.deepEqual(all.body.data.pagination, { page: 1, limit: 20, total: 3, totalPages: 1 });
            const drafts = await request('/api/owner/products?state=draft', { cookie: ownerCookie });
            assert.deepEqual(drafts.body.data.products.map(item => item.id).sort(), [String(draft._id), String(legacyId)].sort());
            const search = await request('/api/owner/products?q=CARBON', { cookie: ownerCookie });
            assert.deepEqual(search.body.data.products.map(item => item.slug), ['carbon-panel']);
            const regex = await request(`/api/owner/products?q=${encodeURIComponent('(part)')}`, { cookie: ownerCookie });
            assert.deepEqual(regex.body.data.products.map(item => item.id), [String(legacyId)]);
            assert.equal((await request(`/api/owner/products?q=${encodeURIComponent('.*')}`, { cookie: ownerCookie })).body.data.products.length, 0);
            const paged = await request('/api/owner/products?limit=2&page=2', { cookie: ownerCookie });
            assert.deepEqual(paged.body.data.pagination, { page: 2, limit: 2, total: 3, totalPages: 2 });
            assert.equal(paged.body.data.products.length, 1);
            for (const query of ['page=0', 'limit=101', 'state=gone', 'sort=name', 'q=', 'state=draft&state=published']) {
                assert.equal((await request(`/api/owner/products?${query}`, { cookie: ownerCookie })).status, 400, query);
            }
        });

        await t.test('owner detail returns the editable view', async () => {
            const view = await current();
            assert.deepEqual({ ...view, createdAt: undefined, updatedAt: undefined }, {
                id: panelId, slug: 'carbon-panel', publicationState: 'published', name: 'Carbon panel', description: null,
                category: { id: String(category._id), name: 'Side panels' }, model: null, availability: 'in_stock', stock: 5,
                price: { amount: 1000, currency: 'INR' }, leadTime: null, imageUrl: '/api/catalog/products/x/image', alt: 'Photo',
                instagramUrl: null, instagramCredit: null, instagramEmbedEnabled: false, createdAt: undefined, updatedAt: undefined,
                sku: null, featured: false, featuredRank: null, lowStockThreshold: null, reservedStock: 0, onHandStock: 5,
                fitment: { status: 'unknown', entries: [], notes: null }, specs: null, installationNotes: null,
                media: [{ id: 'legacy', url: '/api/catalog/products/x/image', alt: 'Photo' }]
            });
            assert.equal((await request('/api/owner/products/not-an-id', { cookie: ownerCookie })).status, 400);
            assert.equal((await request(`/api/owner/products/${new mongoose.Types.ObjectId()}`, { cookie: ownerCookie })).status, 404);
        });

        await t.test('edit validates input, guards concurrency and keeps the slug', async () => {
            const { updatedAt } = await current();
            const stale = new Date(Date.parse(updatedAt) - 1000).toISOString();
            assert.equal((await edit({ name: 'New name' })).status, 400);
            assert.equal((await edit({ expectedUpdatedAt: updatedAt })).status, 400);
            assert.equal((await edit({ slug: 'renamed', expectedUpdatedAt: updatedAt })).status, 400);
            assert.equal((await edit({ name: ' ', expectedUpdatedAt: updatedAt })).status, 400);
            assert.equal((await edit({ leadTime: { minDays: 9, maxDays: 3 }, expectedUpdatedAt: updatedAt })).status, 400);
            assert.equal((await edit({ instagramCredit: 'Rider', expectedUpdatedAt: updatedAt })).status, 400);
            assert.equal((await edit({ instagramUrl: 'https://example.com/p/abc', expectedUpdatedAt: updatedAt })).status, 400);
            assert.equal((await edit({ availability: 'sold', expectedUpdatedAt: updatedAt })).status, 400);
            assert.equal((await request(product(''), {
                method: 'PATCH', cookie: ownerCookie, body: undefined, headers: { 'Content-Type': 'text/plain' }
            })).status, 415);
            const conflict = await edit({ name: 'New name', expectedUpdatedAt: stale });
            assert.equal(conflict.status, 409);
            assert.equal(conflict.body.errors[0].code, 'product_changed');

            const saved = await edit({
                name: 'Carbon side panel', description: 'Pre-preg carbon.', category: 'Fairings', model: 'Royal Enfield GT 650',
                leadTime: { minDays: 3, maxDays: 7 }, alt: 'Carbon side panel on a bike',
                instagramUrl: 'https://instagram.com/p/AbC123', instagramCredit: 'Rider', instagramEmbedEnabled: true,
                expectedUpdatedAt: updatedAt
            });
            assert.equal(saved.status, 200);
            const view = saved.body.data.product;
            assert.equal(view.slug, 'carbon-panel');
            assert.equal(view.name, 'Carbon side panel');
            assert.equal(view.category.name, 'Fairings');
            assert.equal(view.model, 'Royal Enfield GT 650');
            assert.deepEqual(view.leadTime, { minDays: 3, maxDays: 7 });
            assert.equal(view.alt, 'Carbon side panel on a bike');
            assert.equal(view.instagramUrl, 'https://www.instagram.com/p/AbC123/');
            assert.notEqual(view.updatedAt, updatedAt);
            assert.equal((await edit({ name: 'Again', expectedUpdatedAt: updatedAt })).body.errors[0].code, 'product_changed');

            const detail = (await catalogDetail()).body.data;
            assert.equal(detail.name, 'Carbon side panel');
            assert.equal(detail.description, 'Pre-preg carbon.');
            assert.deepEqual(detail.fitment.entries.map(entry => entry.model), ['royal-enfield-gt-650']);

            const cleared = await edit({ instagramUrl: null, instagramCredit: null, instagramEmbedEnabled: false, expectedUpdatedAt: view.updatedAt });
            assert.equal(cleared.status, 200);
            assert.equal(cleared.body.data.product.instagramUrl, null);
            const orphanCredit = await edit({ instagramUrl: null, expectedUpdatedAt: cleared.body.data.product.updatedAt });
            assert.equal(orphanCredit.status, 200);
            const draftEdit = await request(`/api/owner/products/${draft._id}`, {
                method: 'PATCH', cookie: ownerCookie,
                body: { availability: 'in_stock', expectedUpdatedAt: draft.updatedAt.toISOString() }
            });
            assert.equal(draftEdit.status, 400);
            assert.equal(draftEdit.body.errors[0].field, 'availability');
        });

        await t.test('stock updates are guarded by the expected stock', async () => {
            const path = product('/stock');
            const changed = await request(path, { method: 'PATCH', cookie: ownerCookie, body: { stock: 8, expectedStock: 4 } });
            assert.equal(changed.status, 409);
            assert.equal(changed.body.errors[0].code, 'stock_changed');
            assert.equal((await request(path, { method: 'PATCH', cookie: ownerCookie, body: { stock: -1, expectedStock: 5 } })).status, 400);
            const saved = await request(path, { method: 'PATCH', cookie: ownerCookie, body: { stock: 8, expectedStock: 5 } });
            assert.equal(saved.status, 200);
            assert.equal(saved.body.data.product.stock, 8);
        });

        let orderId;
        await t.test('price changes apply to new quotes, never to existing orders', async () => {
            const address = await request('/api/users/me/addresses', { method: 'POST', cookie: rider, body: {
                recipientName: 'Fixture Rider', phone: '9876543210', addressLine1: '1 Test Street', locality: 'Test Locality',
                cityOrDistrict: 'Pune', stateOrUnionTerritory: 'Maharashtra', pincode: '411001'
            } });
            const addressId = address.body.data.addresses[0].id;
            assert.equal((await request('/api/users/me/cart/carbon-panel', { method: 'PUT', cookie: rider, body: { quantity: 1 } })).status, 200);
            const started = await request('/api/users/me/checkout/payment', {
                method: 'POST', cookie: rider, body: { addressId, expectedTotalPaise: 100000, attemptKey: randomUUID() }
            });
            assert.equal(started.status, 201);
            orderId = started.body.data.order.id;

            const price = body => request(product('/price'), { method: 'PATCH', cookie: ownerCookie, body });
            assert.equal((await price({ amount: 12.345, expectedAmount: 1000 })).status, 400);
            assert.equal((await price({ amount: -1, expectedAmount: 1000 })).status, 400);
            assert.equal((await price({ amount: 1250 })).status, 400);
            assert.equal((await price({ amount: '1250', expectedAmount: 1000 })).status, 400);
            const stale = await price({ amount: 1250, expectedAmount: 999 });
            assert.equal(stale.status, 409);
            assert.equal(stale.body.errors[0].code, 'price_changed');
            const saved = await price({ amount: 1250.5, expectedAmount: 1000 });
            assert.equal(saved.status, 200);
            assert.equal(saved.body.data.product.pricePaise, 125050);
            assert.equal((await Product.findById(panelId).lean()).price, 1250.5);
            assert.equal((await price({ amount: 1250.5, expectedAmount: 1000 })).status, 409);
            assert.equal((await price({ amount: 10, expectedAmount: null })).status, 409);

            const order = await request(`/api/users/me/orders/${orderId}`, { cookie: rider });
            assert.equal(order.body.data.order.items[0].unitPricePaise, 100000);
            assert.equal(order.body.data.order.totalPaise, 100000);
            assert.equal((await request(`/api/users/me/orders/${orderId}/cancel`, { method: 'POST', cookie: rider })).status, 200);
            const quote = await request('/api/users/me/checkout/quote', { method: 'POST', cookie: rider, body: { addressId } });
            assert.equal(quote.body.data.subtotalPaise, 125050);
        });

        await t.test('unpublish hides the product and publish restores it', async () => {
            const publication = (state, id = panelId) => request(`/api/owner/products/${id}/publication`, { method: 'PATCH', cookie: ownerCookie, body: { state } });
            assert.equal((await publication('archived')).status, 400);
            assert.equal((await publication('draft')).status, 400);
            const hidden = await publication('unpublished');
            assert.equal(hidden.status, 200);
            assert.equal(hidden.body.data.product.publicationState, 'unpublished');
            assert.equal((await catalogDetail()).status, 404);
            assert.equal((await catalogSlugs()).includes('carbon-panel'), false);
            assert.deepEqual(await riderCart(), [['carbon-panel', 'unavailable', 'product_unavailable']]);
            assert.equal((await publication('unpublished')).status, 200);

            const shown = await publication('published');
            assert.equal(shown.status, 200);
            assert.equal((await catalogDetail()).status, 200);
            assert.deepEqual(await riderCart(), [['carbon-panel', 'available', null]]);
            const legacy = await publication('published', String(legacyId));
            assert.equal(legacy.status, 409);
            assert.equal(legacy.body.errors[0].code, 'not_publishable');
            assert.equal((await publication('published', String(new mongoose.Types.ObjectId()))).status, 404);
        });

        await t.test('delete archives the product, keeps history and blocks further changes', async () => {
            const archived = await request(product(''), { method: 'DELETE', cookie: ownerCookie });
            assert.equal(archived.status, 200);
            assert.equal(archived.body.data.product.publicationState, 'archived');
            assert.ok(await Product.exists({ _id: panelId }));
            assert.equal((await catalogDetail()).status, 404);
            assert.equal((await catalogSlugs()).includes('carbon-panel'), false);
            assert.deepEqual(await riderCart(), [['carbon-panel', 'unavailable', 'product_unavailable']]);
            const order = await request(`/api/users/me/orders/${orderId}`, { cookie: rider });
            assert.equal(order.body.data.order.items[0].slug, 'carbon-panel');

            assert.equal((await request(product(''), { method: 'DELETE', cookie: ownerCookie })).status, 200);
            const { updatedAt } = await current();
            for (const response of [
                await edit({ name: 'Revived', expectedUpdatedAt: updatedAt }),
                await request(product('/publication'), { method: 'PATCH', cookie: ownerCookie, body: { state: 'published' } }),
                await request(product('/price'), { method: 'PATCH', cookie: ownerCookie, body: { amount: 1, expectedAmount: 1250.5 } })
            ]) {
                assert.equal(response.status, 409);
                assert.equal(response.body.errors[0].code, 'product_archived');
            }
            assert.equal((await request(`/api/owner/products/${new mongoose.Types.ObjectId()}`, { method: 'DELETE', cookie: ownerCookie })).status, 404);
            const requestId = randomUUID();
            const traced = await request('/api/owner/products?state=archived', { cookie: ownerCookie, headers: { 'X-Request-Id': requestId } });
            assert.equal(traced.headers.get('x-request-id'), requestId);
            assert.deepEqual(traced.body.data.products.map(item => item.id), [panelId]);
        });

        await t.test('the deprecated legacy delete archives instead of deleting', async () => {
            const path = `/api/products/delete/${draft._id}`;
            assert.equal((await request(path, { method: 'DELETE' })).status, 401);
            assert.equal((await request(path, { method: 'DELETE', cookie: rider })).status, 403);
            const removed = await request(path, { method: 'DELETE', cookie: ownerCookie });
            assert.equal(removed.status, 200);
            assert.deepEqual(removed.body, { statusCode: 200, data: null, message: 'Product deleted successfully', success: true });
            assert.equal(removed.headers.get('deprecation'), 'true');
            assert.equal(removed.headers.get('link'), `</api/owner/products/${draft._id}>; rel="successor-version"`);
            assert.equal((await Product.findById(draft._id).lean()).publicationState, 'archived');
            assert.equal((await request(path, { method: 'DELETE', cookie: ownerCookie })).status, 200);
            assert.equal((await request('/api/products/delete/bad', { method: 'DELETE', cookie: ownerCookie })).status, 400);
            assert.equal((await request(`/api/products/delete/${new mongoose.Types.ObjectId()}`, { method: 'DELETE', cookie: ownerCookie })).status, 404);
        });

        await t.test('logs carry no identifiers or product details', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('owner.product_archived'), 'debug events are emitted');
            for (const secret of [panelId, 'Carbon side panel', 'carbon-panel', 'product-owner@example.test', mongo.getUri()]) {
                assert.equal(output.includes(secret), false, 'log output leaked a sensitive value');
            }
        });
    } finally {
        console.log = consoleLog;
        console.error = consoleError;
        setRazorpayClientForTests(null);
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
    }
});
