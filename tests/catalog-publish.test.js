import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { User } from '../src/models/user.model.js';
import { Session } from '../src/models/session.model.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { Product } from '../src/models/product.models.js';
import { Categories } from '../src/models/categories.model.js';
import { provisionOwner } from '../scripts/provision-owner.js';

const base = { name: 'Review carbon panel', category: 'Review panels', description: 'Synthetic review part.',
    price: '1250.50', availability: 'in_stock', stock: '7', model: 'Interceptor 650', minDays: '2', maxDays: '5', alt: 'Review panel photo' };
const listKeys = ['slug', 'name', 'category', 'media', 'price', 'availability', 'leadTime', 'featured'];

test('owner multipart publish through public list, detail, and photo with disposable MongoDB', async t => {
    const previousOrigin = process.env.STOREFRONT_ORIGINS;
    const mongo = await MongoMemoryServer.create();
    let server;
    try {
        await mongoose.connect(mongo.getUri(), { dbName: 'catalog_publish_m3_test' });
        await Promise.all([User.init(), Session.init(), AuthRateLimit.init(), Product.init(), Categories.init()]);
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;
        const headers = { Origin: origin, 'X-Requested-With': 'manly-storefront' };
        const get = path => fetch(origin + path);
        const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#187f80' } }).png().toBuffer();
        const form = (fields = base, bytes = png, mime = 'image/png') => {
            const result = new FormData();
            for (const [key, value] of Object.entries(fields)) result.append(key, value);
            if (bytes !== null) result.append('photo', new Blob([bytes], { type: mime }), 'review-photo');
            return result;
        };
        const publish = (cookie, body = form(), extraHeaders = {}) => fetch(origin + '/api/products/publish', {
            method: 'POST', headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders }, body
        });
        const owner = await User.create({ username: 'upload-owner', fullname: 'Upload Owner', email: 'upload-owner@example.test', password: 'ReviewOwner!2026' });
        await provisionOwner(String(owner._id));
        await User.create({ username: 'upload-rider', fullname: 'Upload Rider', email: 'upload-rider@example.test', password: 'ReviewRider!2026' });
        const login = async (loginField, password) => {
            const response = await fetch(origin + '/api/users/login', { method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ loginField, password }) });
            assert.equal(response.status, 200);
            await response.json();
            return response.headers.getSetCookie()[0].split(';')[0];
        };
        const ownerCookie = await login('upload-owner', 'ReviewOwner!2026');
        const customerCookie = await login('upload-rider', 'ReviewRider!2026');
        const request = globalThis.fetch;
        const preview = (cookie, payload, extraHeaders = {}) => request(origin + '/api/owner/instagram/preview', {
            method: 'POST', body: JSON.stringify(payload), headers: {
                ...headers, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders
            }
        });

        await t.test('guests/customers cannot publish and owner CSRF checks remain enforced', async () => {
            for (const [cookie, expected] of [[undefined, 401], [customerCookie, 403]]) {
                const response = await publish(cookie);
                assert.equal(response.status, expected);
                assert.equal((await response.json()).success, false);
            }
            for (const h of [{ Origin: 'https://evil.invalid' }, { 'X-Requested-With': '' }]) {
                const response = await publish(ownerCookie, form(), h);
                assert.equal(response.status, 403);
                await response.json();
            }
            assert.equal(await Product.countDocuments(), 0);
        });
        await t.test('only owners can preview and malformed URLs fail before calling Meta', async t => {
            const provider = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected Meta call'); });
            const instagramUrl = 'https://instagram.com/reel/Test_Reel';
            for (const [cookie, expected, extraHeaders] of [
                [undefined, 401], [customerCookie, 403], [ownerCookie, 403, { Origin: 'https://evil.invalid' }],
                [ownerCookie, 415, { 'Content-Type': 'text/plain' }]
            ]) {
                const response = await preview(cookie, { instagramUrl }, extraHeaders);
                assert.equal(response.status, expected);
                assert.equal((await response.json()).success, false);
            }
            for (const value of [undefined, null, ' ', 'http://instagram.com/p/Test/', 'https://instagram.com.evil.test/p/Test/',
                'https://@instagram.com/p/Test/', 'https://instagram.com:8443/p/Test/', 'https://instagram.com/explore/',
                'https://instagram.com/a/../p/Test/', 'https://instagram.com/reel/Test/extra']) {
                const response = await preview(ownerCookie, { instagramUrl: value });
                assert.equal(response.status, 400, String(value));
                const result = await response.json();
                assert.equal(result.success, false);
                assert.equal(result.errors[0].field, 'instagramUrl');
            }
            assert.equal(provider.mock.callCount(), 0);
        });
        await t.test('Meta preview returns status only, caches success, and falls back on provider failure', async t => {
            await AuthRateLimit.deleteMany({});
            const canonical = 'https://www.instagram.com/reel/Test_Reel/';
            const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({ html: '<blockquote>provider markup</blockquote>' }));
            const checkPreview = async (instagramUrl, expectedUrl, status) => {
                const response = await preview(ownerCookie, { instagramUrl });
                assert.equal(response.status, 200);
                assert.equal(response.headers.get('cache-control'), 'no-store');
                assert.deepEqual(await response.json(), {
                    statusCode: 200, data: { instagramUrl: expectedUrl, status }, message: 'Instagram preview checked', success: true
                });
            };
            await checkPreview(' https://INSTAGRAM.COM/reel/Test_Reel?igsh=secret#fragment ', canonical, 'embeddable');
            await checkPreview(canonical, canonical, 'embeddable');
            assert.equal(provider.mock.callCount(), 1);
            const [endpoint, options] = provider.mock.calls[0].arguments;
            assert.equal(endpoint.origin + endpoint.pathname, 'https://graph.facebook.com/v27.0/instagram_oembed');
            assert.deepEqual([...endpoint.searchParams], [['url', canonical], ['omitscript', 'true']]);
            assert.equal(options.redirect, 'error');

            const declaredBody = { getReader: t.mock.fn() };
            const failures = [
                () => { throw new TypeError('Network failure'); },
                () => Response.json({ error: { message: 'Private provider error' } }, { status: 503 }),
                () => Response.redirect('https://example.test/redirect'),
                () => new Response('{malformed JSON'),
                () => Response.json({ html: 'x'.repeat(64 * 1024) }),
                () => ({ ok: true, headers: new Headers({ 'content-length': String(64 * 1024 + 1) }),
                    body: declaredBody }),
                (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
            ];
            const unavailable = 'https://www.instagram.com/p/Unavailable/';
            for (const failure of failures) {
                provider.mock.mockImplementation(failure);
                await checkPreview(unavailable, unavailable, 'link_only');
            }
            assert.equal(provider.mock.callCount(), 1 + failures.length);
            assert.equal(declaredBody.getReader.mock.callCount(), 0);

            provider.mock.mockImplementation(() => Response.json({ html: '<blockquote>available now</blockquote>' }));
            await checkPreview(unavailable, unavailable, 'embeddable');
        });
        await t.test('preview uses the existing rate limit and Retry-After envelope', async t => {
            await AuthRateLimit.deleteMany({});
            const bucketStart = Math.floor(Date.now() / 60_000) * 60_000;
            t.mock.method(Date, 'now', () => bucketStart);
            for (let attempt = 0; attempt < 15; attempt++) {
                const response = await preview(ownerCookie, {});
                assert.equal(response.status, 400);
                await response.json();
            }
            const response = await preview(ownerCookie, {});
            assert.equal(response.status, 429);
            assert.equal(response.headers.get('retry-after'), '60');
            assert.deepEqual(await response.json(), { success: false, message: 'Too many requests', errors: [] });
        });
        await t.test('publish with all Instagram fields keeps the original public photo and works without Meta', async t => {
            const provider = t.mock.method(globalThis, 'fetch', (url, options) => {
                if (String(url).startsWith(origin + '/')) return request(url, options);
                throw new Error('Meta unavailable');
            });
            const response = await publish(ownerCookie, form({
                ...base, instagramUrl: 'https://instagram.com/p/Demo_Post?source=share#photo',
                instagramCredit: '  Rider <Carbon> & Team  ', instagramEmbedEnabled: 'true'
            }));
            assert.equal(response.status, 201);
            assert.deepEqual(await response.json(), { statusCode: 201, data: { slug: 'review-carbon-panel' }, message: 'Product published', success: true });
            const list = await get('/api/catalog/products');
            assert.equal(list.status, 200);
            const { data } = await list.json();
            assert.deepEqual(Object.keys(data.products[0]).sort(), [...listKeys].sort());
            assert.equal(data.products[0].name, base.name);
            assert.deepEqual(data.filters.models, [{ key: 'interceptor-650', name: 'Interceptor 650', count: 1 }]);
            const detail = await get('/api/catalog/products/review-carbon-panel');
            assert.equal(detail.status, 200);
            const product = (await detail.json()).data;
            assert.deepEqual(Object.keys(product).sort(), [...listKeys, 'description', 'fitment', 'installationNotes',
                'instagramUrl', 'instagramCredit', 'instagramEmbedEnabled', 'sku', 'specs'].sort());
            assert.equal(product.instagramUrl, 'https://www.instagram.com/p/Demo_Post/');
            assert.equal(product.instagramCredit, 'Rider <Carbon> & Team');
            assert.equal(product.instagramEmbedEnabled, true);
            assert.equal(product.description, base.description);
            assert.equal(product.category.name, base.category);
            assert.deepEqual(product.price, { amount: 1250.5, currency: 'INR' });
            assert.deepEqual(product.leadTime, { minDays: 2, maxDays: 5, note: null });
            assert.match(product.media[0].url, /^\/api\/catalog\/products\/review-carbon-panel\/image\?v=[a-f0-9]{16}$/);
            assert.equal(Object.hasOwn(product, 'stock'), false);
            assert.equal(Object.hasOwn(data.products[0], 'stock'), false);
            assert.equal(Object.hasOwn(product, 'catalogueImage'), false);
            const image = await get(product.media[0].url);
            assert.equal(image.status, 200);
            assert.equal(image.headers.get('content-type'), 'image/webp');
            assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
            assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).format, 'webp');
            const stored = await Product.findOne({ slug: 'review-carbon-panel' });
            assert.equal(stored.stock, 7);
            assert.equal(stored.catalogueImage, undefined);
            assert.equal(stored.publicCatalog.instagramCredit, 'Rider <Carbon> & Team');
            assert.equal(provider.mock.calls.some(call => !String(call.arguments[0]).startsWith(origin + '/')), false);
        });
        await t.test('price on request and optional fitment/lead time retain null/unknown semantics; all three photo types work', async () => {
            for (const format of ['jpeg', 'webp']) {
                const bytes = await sharp(png).toFormat(format).toBuffer();
                const response = await publish(ownerCookie, form({ name: `Request price ${format}`, category: base.category,
                    availability: 'made_to_order', stock: '0', price: '' }, bytes, `image/${format}`));
                assert.equal(response.status, 201);
                const { slug } = (await response.json()).data;
                const detail = (await (await get('/api/catalog/products/' + slug)).json()).data;
                assert.equal(detail.price, null);
                assert.equal(detail.instagramUrl, null);
                assert.equal(detail.instagramCredit, null);
                assert.equal(detail.instagramEmbedEnabled, false);
                assert.equal(detail.leadTime, null);
                assert.deepEqual(detail.fitment, { status: 'unknown', entries: [], notes: null });
                const photo = await get(detail.media[0].url);
                assert.equal(photo.status, 200);
                assert.equal(photo.headers.get('content-type'), 'image/webp');
                assert.equal((await sharp(Buffer.from(await photo.arrayBuffer())).metadata()).format, 'webp');
            }
        });
        await t.test('Instagram multipart field errors are explicit', async () => {
            const validUrl = { instagramUrl: 'https://www.instagram.com/p/Demo_Post/' };
            for (const [fields, field] of [
                [{ instagramCredit: 'A rider' }, 'instagramCredit'],
                [{ instagramEmbedEnabled: 'true' }, 'instagramEmbedEnabled'],
                [{ ...validUrl, instagramCredit: 'x'.repeat(81) }, 'instagramCredit'],
                [{ ...validUrl, instagramEmbedEnabled: 'yes' }, 'instagramEmbedEnabled']
            ]) {
                const response = await publish(ownerCookie, form({ ...base, ...fields }));
                assert.equal(response.status, 400);
                assert.equal((await response.json()).errors[0].field, field);
            }
        });
        await t.test('invalid fields and missing/corrupt/disallowed photos leave no listing or category', async () => {
            const count = await Product.countDocuments();
            const categoryCount = await Categories.countDocuments();
            const cases = [
                [{ price: '-1' }, png], [{ price: '1.234' }, png], [{ stock: '-1' }, png],
                [{ availability: 'in_stock', stock: '0' }, png], [{ availability: 'invalid' }, png],
                [{ minDays: '6', maxDays: '2' }, png], [{ maxDays: '' }, png],
                [{ instagramUrl: 'https://instagram.com.example.test/p/Demo_Post/' }, png],
                [{ instagramUrl: 'https://user@instagram.com/p/Demo_Post/' }, png],
                [{ instagramUrl: 'https://instagram.com:8443/reel/Demo_Reel/' }, png],
                [{ name: 'x'.repeat(121) }, png], [{ model: '!!!' }, png], [{ extra: 'ignored?' }, png],
                [{}, null], [{}, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
                [{}, Buffer.from([0xff, 0xd8, 0xff, 0xe0])], [{}, png.subarray(0, 30)]
            ];
            for (const [fields, bytes] of cases) {
                const response = await publish(ownerCookie, form({ ...base, name: 'Invalid upload', category: 'Invalid new category', ...fields }, bytes));
                assert.equal(response.status, 400, JSON.stringify(fields));
                assert.equal((await response.json()).success, false);
                assert.equal(await Product.countDocuments(), count);
                assert.equal(await Categories.countDocuments(), categoryCount);
            }
            assert.equal((await get('/api/catalog/products/invalid-upload')).status, 404);
            assert.equal((await get('/api/catalog/products/invalid-upload/image')).status, 404);
        });
        await t.test('multipart rejects repeated fields, extra files, oversize photos and non-multipart bodies', async () => {
            const count = await Product.countDocuments();
            const repeated = form(); repeated.append('name', 'Another name');
            const extraPhoto = form(); extraPhoto.append('photo', new Blob([png]), 'extra.png');
            const wrongPhoto = form(base, null); wrongPhoto.append('image', new Blob([png]), 'wrong.png');
            for (const body of [repeated, extraPhoto, wrongPhoto]) {
                const response = await publish(ownerCookie, body);
                assert.equal(response.status, 400);
                await response.json();
            }
            const oversize = await publish(ownerCookie, form(base, Buffer.alloc(4 * 1024 * 1024 + 1)));
            assert.equal(oversize.status, 413);
            assert.match((await oversize.json()).message, /4 MiB/);
            const json = await publish(ownerCookie, '{}', { 'Content-Type': 'application/json' });
            assert.equal(json.status, 415); await json.json();
            assert.equal(await Product.countDocuments(), count);
        });
        await t.test('duplicate names and simultaneous duplicates return clear 409 without replacing photo or listing', async () => {
            const duplicate = await publish(ownerCookie);
            assert.equal(duplicate.status, 409);
            assert.match((await duplicate.json()).message, /name already exists/);
            const responses = await Promise.all([publish(ownerCookie, form({ ...base, name: 'Race panel', category: 'Concurrent category' })),
                publish(ownerCookie, form({ ...base, name: 'Race panel', category: 'Concurrent category' }))]);
            assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
            await Promise.all(responses.map(r => r.json()));
            assert.equal(await Product.countDocuments({ slug: 'race-panel' }), 1);
            assert.equal(await Categories.countDocuments({ name: 'Concurrent category' }), 1);
        });
        await t.test('4 MiB boundary is accepted and unpublished or deleted photos are unavailable', async () => {
            const padded = Buffer.concat([png, Buffer.alloc(4 * 1024 * 1024 - png.length)]);
            const response = await publish(ownerCookie, form({ ...base, name: 'Boundary panel' }, padded));
            assert.equal(response.status, 201); await response.json();
            await Product.updateOne({ slug: 'boundary-panel' }, { $set: { publicationState: 'unpublished' } });
            assert.equal((await get('/api/catalog/products/boundary-panel')).status, 404);
            assert.equal((await get('/api/catalog/products/boundary-panel/image')).status, 404);
            await Product.deleteOne({ slug: 'boundary-panel' });
            assert.equal((await get('/api/catalog/products/boundary-panel/image')).status, 404);
        });
        await t.test('historical public products retain their existing link and get public defaults', async () => {
            const { _id: category } = await Categories.findOne({ name: base.category });
            const instagramUrl = 'https://instagram.com/p/Legacy_Link';
            for (const [slug, fields] of [['legacy-with-link', { instagramUrl }], ['legacy-without-link', {}]]) {
                await Product.collection.insertOne({ name: slug, category, price: 0, slug, publicationState: 'published',
                    publicCatalog: { name: slug, category, ...fields } });
                const response = await get('/api/catalog/products/' + slug);
                assert.equal(response.status, 200);
                const { data } = await response.json();
                assert.equal(data.instagramUrl, fields.instagramUrl ?? null);
                assert.equal(data.instagramCredit, null);
                assert.equal(data.instagramEmbedEnabled, false);
            }
        });
    } finally {
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
        if (previousOrigin === undefined) delete process.env.STOREFRONT_ORIGINS;
        else process.env.STOREFRONT_ORIGINS = previousOrigin;
    }
});
