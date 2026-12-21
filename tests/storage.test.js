import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';
import { Product } from '../src/models/product.models.js';
import { ProductImage } from '../src/models/product-image.model.js';
import { setStorageProvidersForTests } from '../src/container.js';
import { createR2Provider } from '../src/services/storage/providers/r2.provider.js';
import { signRequest, emptyPayloadHash } from '../src/services/storage/providers/sigv4.js';
import { createImageCache } from '../src/services/storage/image-cache.js';
import { imageCache } from '../src/services/storage/image-storage.service.js';
import { encodeProductImage } from '../src/utils/image-upload.js';
import { withApi } from './helpers/harness.js';
import { fakeR2Fetch, fakeR2Settings } from './helpers/fake-r2.js';

const photo = (width = 900, height = 600) => sharp({ create: { width, height, channels: 3, background: '#187f80' } }).jpeg().toBuffer();
const noFollow = (url) => new Promise((resolve, reject) => {
    http.get(url, response => { response.resume(); resolve({ status: response.statusCode, headers: response.headers }); }).on('error', reject);
});

test('SigV4 matches the published AWS test vectors', () => {
    const vanilla = signRequest({
        method: 'GET', path: '/', headers: { host: 'example.amazonaws.com' }, body: '',
        accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
        region: 'us-east-1', service: 'service', date: new Date('2015-08-30T12:36:00Z')
    });
    assert.equal(vanilla.Authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, '
        + 'SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
    // AWS S3 docs, "GET Object" with a Range header.
    const s3 = signRequest({
        method: 'GET', path: '/test.txt', body: '',
        headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': emptyPayloadHash },
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        region: 'us-east-1', service: 's3', date: new Date('2013-05-24T00:00:00Z')
    });
    assert.match(s3.Authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('the photo cache is capped by bytes, evicts the least recently used, expires and forgets', () => {
    let clock = 0;
    const cache = createImageCache({ maxBytes: 100, ttlMs: 1000, now: () => clock });
    for (const name of ['a', 'b', 'c', 'd']) cache.set(`${name}:full`, name.toUpperCase(), 20);
    assert.equal(cache.get('a:full'), 'A', 'a is now the most recent');
    cache.set('e:full', 'E', 20); cache.set('f:full', 'F', 20);
    assert.equal(cache.bytes <= 100, true);
    assert.equal(cache.get('b:full'), null, 'the least recently used went first');
    assert.equal(cache.get('a:full'), 'A');
    cache.set('huge', 'H', 80);
    assert.equal(cache.get('huge'), null, 'one photo may not take more than a quarter of the cache');
    cache.forget('a:');
    assert.equal(cache.get('a:full'), null);
    clock = 2000;
    assert.equal(cache.get('e:full'), null, 'entries expire');
    assert.equal(createImageCache({ maxBytes: 0 }).set('x', 1, 1), undefined, 'a zero cap stores nothing');
});

test('the R2 provider signs every call, uploads both sizes and publishes CDN URLs', async () => {
    const r2 = fakeR2Fetch(fakeR2Settings);
    const provider = createR2Provider(fakeR2Settings, { fetchImpl: r2.fetchImpl });
    const encoded = await encodeProductImage(await photo());
    const { storage } = await provider.store({ productId: 'p1', imageId: 'i1', encoded });
    assert.deepEqual(storage, { provider: 'r2', key: `products/p1/i1/${encoded.hash}.webp`, thumbKey: `products/p1/i1/${encoded.hash}-600.webp` });
    assert.equal(r2.objects.get(storage.key).type, 'image/webp');
    assert.deepEqual(await provider.objects.head(storage.key), { size: encoded.bytes.length });
    assert.equal(await provider.objects.head('missing'), null);
    assert.deepEqual(await provider.objects.get(storage.thumbKey), encoded.thumb);
    assert.equal(provider.publicUrl(storage), `https://img.shop.test/${storage.key}`);
    assert.equal(provider.publicUrl(storage, { thumbnail: true }), `https://img.shop.test/${storage.thumbKey}`);
    await provider.discard({ storage });
    assert.equal(r2.objects.size, 0);

    const wrong = createR2Provider({ ...fakeR2Settings, secretAccessKey: 'wrong' }, { fetchImpl: r2.fetchImpl });
    await assert.rejects(wrong.objects.put('k', Buffer.from('x'), 'image/webp'), { statusCode: 503 });
    const down = createR2Provider(fakeR2Settings, { fetchImpl: async () => { throw new TypeError('network'); } });
    await assert.rejects(down.objects.get('k'), { statusCode: 503 });
});

test('new uploads go to the active provider, old photos stay where they are, and the cache never hides an unpublish', async t => {
    const r2 = fakeR2Fetch(fakeR2Settings);
    const settings = { STORAGE_PROVIDER: 'mongo', R2_ACCOUNT_ID: fakeR2Settings.accountId, R2_ACCESS_KEY_ID: fakeR2Settings.accessKeyId,
        R2_SECRET_ACCESS_KEY: fakeR2Settings.secretAccessKey, R2_BUCKET: fakeR2Settings.bucket, R2_PUBLIC_BASE_URL: fakeR2Settings.publicBaseUrl };
    await withApi('storage_providers_test', { env: settings }, async ({ request, ownerCookie, origin }) => {
        setStorageProvidersForTests({ r2: createR2Provider(fakeR2Settings, { fetchImpl: r2.fetchImpl }) });
        try {
            imageCache().clear();
            const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
            const upload = async (id, name = 'p.jpg') => {
                const form = new FormData();
                form.set('alt', 'Panel');
                form.set('photo', new Blob([await photo(1800, 1200)], { type: 'image/jpeg' }), name);
                const response = await owner(`/api/owner/products/${id}/images`, { method: 'POST', body: form });
                assert.equal(response.status, 201);
                return response;
            };
            const created = await owner('/api/owner/products', { method: 'POST', body: { name: 'Stored Panel', category: 'Panels', price: 100 } });
            const id = created.body.data.product.id;

            // 1. Mongo is the default: bytes in the document, internal URL, cache fills.
            await upload(id);
            await owner(`/api/owner/products/${id}/publication`, { method: 'PATCH', body: { state: 'published' } });
            const [mongoPhoto] = (await request('/api/catalog/products/stored-panel')).body.data.media;
            assert.match(mongoPhoto.url, /^\/api\/catalog\/products\/stored-panel\/images\/[a-f0-9]{24}\?v=[a-f0-9]{16}$/);
            const stored = await ProductImage.findOne({ product: id }).lean();
            assert.ok(stored.bytes && !stored.storage);
            const first = await request(mongoPhoto.url, { raw: true });
            const second = await request(mongoPhoto.url, { raw: true });
            assert.match(first.headers.get('server-timing'), /cache;desc="miss"/);
            assert.match(second.headers.get('server-timing'), /cache;desc="hit"/);
            assert.deepEqual(Buffer.from(await second.arrayBuffer()), Buffer.from(stored.bytes.buffer));
            await first.arrayBuffer();

            await t.test('unpublishing hides a cached photo at once', async () => {
                await owner(`/api/owner/products/${id}/publication`, { method: 'PATCH', body: { state: 'unpublished' } });
                assert.equal((await request(mongoPhoto.url)).status, 404);
                await owner(`/api/owner/products/${id}/publication`, { method: 'PATCH', body: { state: 'published' } });
                assert.equal((await request(mongoPhoto.url, { raw: true })).status, 200);
            });

            // 2. Switch to r2: the new photo is on the CDN, the old one still serves from MongoDB.
            process.env.STORAGE_PROVIDER = 'r2';
            await upload(id);
            const media = (await request('/api/catalog/products/stored-panel')).body.data.media;
            assert.equal(media.length, 2);
            const [oldPhoto, newPhoto] = media;
            assert.equal(oldPhoto.url, mongoPhoto.url, 'the old photo keeps its API URL');
            assert.match(newPhoto.url, /^https:\/\/img\.shop\.test\/products\/[a-f0-9]{24}\/[a-f0-9]{24}\/[a-f0-9]{16}\.webp$/);
            assert.match(newPhoto.thumbnailUrl, /-600\.webp$/);
            assert.equal((await request(oldPhoto.url, { raw: true })).status, 200);
            const record = await ProductImage.findOne({ product: id, storage: { $exists: true } }).lean();
            assert.equal(record.bytes, undefined);
            assert.equal(record.storage.provider, 'r2');
            assert.equal(r2.objects.size, 2);
            const owned = (await owner(`/api/owner/products/${id}`)).body.data.product.media;
            assert.equal(owned[1].url, newPhoto.url);

            await t.test('the API photo route redirects to the CDN, thumbnail included', async () => {
                const internal = `/api/catalog/products/stored-panel/images/${record._id}`;
                const full = await noFollow(origin + internal);
                assert.equal(full.status, 302);
                assert.equal(full.headers.location, newPhoto.url);
                assert.match(full.headers['server-timing'], /db;dur=/);
                assert.equal((await noFollow(`${origin}${internal}?w=600`)).headers.location, newPhoto.thumbnailUrl);
                const unpublished = await owner(`/api/owner/products/${id}/publication`, { method: 'PATCH', body: { state: 'unpublished' } });
                assert.equal(unpublished.status, 200);
                assert.equal((await noFollow(origin + internal)).status, 404);
                await owner(`/api/owner/products/${id}/publication`, { method: 'PATCH', body: { state: 'published' } });
            });

            await t.test('removing an r2 photo deletes its objects and record', async () => {
                const removed = await owner(`/api/owner/products/${id}/images/${record._id}`, { method: 'DELETE' });
                assert.equal(removed.status, 200);
                assert.equal(r2.objects.size, 0);
                assert.equal(await ProductImage.countDocuments({ _id: record._id }), 0);
            });

            await t.test('if r2 is down, an upload fails cleanly and leaves nothing behind', async () => {
                setStorageProvidersForTests({ r2: createR2Provider(fakeR2Settings, { fetchImpl: async () => { throw new TypeError('down'); } }) });
                const form = new FormData();
                form.set('alt', 'x');
                form.set('photo', new Blob([await photo()], { type: 'image/jpeg' }), 'p.jpg');
                const failed = await owner(`/api/owner/products/${id}/images`, { method: 'POST', body: form });
                assert.equal(failed.status, 503);
                assert.equal(await ProductImage.countDocuments({ product: id }), 1);
            });
        } finally {
            setStorageProvidersForTests(null);
            imageCache().clear();
            delete process.env.STORAGE_PROVIDER;
        }
    });
});

test('quick publish stores the photo on the active provider', async () => {
    const r2 = fakeR2Fetch(fakeR2Settings);
    const settings = { STORAGE_PROVIDER: 'r2', R2_ACCOUNT_ID: fakeR2Settings.accountId, R2_ACCESS_KEY_ID: fakeR2Settings.accessKeyId,
        R2_SECRET_ACCESS_KEY: fakeR2Settings.secretAccessKey, R2_BUCKET: fakeR2Settings.bucket, R2_PUBLIC_BASE_URL: fakeR2Settings.publicBaseUrl };
    await withApi('storage_quick_publish_test', { env: settings }, async ({ request, ownerCookie }) => {
        setStorageProvidersForTests({ r2: createR2Provider(fakeR2Settings, { fetchImpl: r2.fetchImpl }) });
        try {
            const form = new FormData();
            for (const [key, value] of Object.entries({ name: 'Quick Panel', category: 'Panels', price: '100', availability: 'in_stock', stock: '2', alt: 'Quick' })) form.append(key, value);
            form.append('photo', new Blob([await photo()], { type: 'image/jpeg' }), 'q.jpg');
            const published = await request('/api/products/publish', { method: 'POST', cookie: ownerCookie, body: form });
            assert.equal(published.status, 201);
            const slug = published.body.data.slug;
            const product = await Product.findOne({ slug }).select('+catalogueImage').lean();
            assert.equal(product.catalogueImage, undefined, 'no photo bytes on the product');
            assert.match((await request(`/api/catalog/products/${slug}`)).body.data.media[0].url, /^https:\/\/img\.shop\.test\/products\//);
            assert.equal(r2.objects.size, 2);
            await request('/api/catalog/products/' + slug + '/image', { raw: true }).then(response => assert.equal(response.status, 404));
        } finally {
            setStorageProvidersForTests(null);
            imageCache().clear();
        }
    });
});

test('the R2 migration is a dry run by default, verifies before switching, is idempotent and deletes only on request', async () => {
    const { migrateImagesToR2 } = await import('../scripts/migrate-images-to-r2.js');
    const r2 = fakeR2Fetch(fakeR2Settings);
    const provider = createR2Provider(fakeR2Settings, { fetchImpl: r2.fetchImpl });
    await withApi('storage_migration_test', { env: { R2_PUBLIC_BASE_URL: fakeR2Settings.publicBaseUrl } }, async ({ request, ownerCookie, origin }) => {
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const created = await owner('/api/owner/products', { method: 'POST', body: { name: 'Moving Panel', category: 'Panels', price: 100 } });
        const id = created.body.data.product.id;
        for (const name of ['one.jpg', 'two.jpg']) {
            const form = new FormData();
            form.set('alt', name);
            form.set('photo', new Blob([await photo(1000 + name.length, 700)], { type: 'image/jpeg' }), name);
            assert.equal((await owner(`/api/owner/products/${id}/images`, { method: 'POST', body: form })).status, 201);
        }
        await owner(`/api/owner/products/${id}/publication`, { method: 'PATCH', body: { state: 'published' } });
        // A photo stored before re-encoding must be skipped, not copied.
        const oldId = (await ProductImage.create({ product: id, bytes: await photo(100, 100), mime: 'image/jpeg' }))._id;

        const dry = await migrateImagesToR2({ report: () => {} });
        assert.deepEqual(dry, { scanned: 3, copied: 2, alreadyDone: 0, skipped: 1, failed: 0, sourceDeleted: 0 });
        assert.equal(r2.calls.length, 0, 'a dry run never touches R2');
        assert.equal(await ProductImage.countDocuments({ storage: { $exists: true } }), 0);
        await assert.rejects(migrateImagesToR2({ apply: true }), /needs R2_ACCOUNT_ID/);

        // A copy that does not verify is not switched over.
        const corrupting = createR2Provider(fakeR2Settings, { fetchImpl: async (url, init) => {
            const response = await r2.fetchImpl(url, init);
            return init.method === 'GET' && response.ok ? new Response(Buffer.from('corrupt'), { status: 200 }) : response;
        } });
        const bad = await migrateImagesToR2({ apply: true, provider: corrupting, report: () => {} });
        assert.equal(bad.failed, 2);
        assert.equal(await ProductImage.countDocuments({ storage: { $exists: true } }), 0, 'unverified photos stay in MongoDB');

        const applied = await migrateImagesToR2({ apply: true, provider, report: () => {} });
        assert.deepEqual(applied, { scanned: 3, copied: 2, alreadyDone: 0, skipped: 1, failed: 0, sourceDeleted: 0 });
        assert.equal(await ProductImage.countDocuments({ 'storage.provider': 'r2', bytes: { $exists: true } }), 2, 'MongoDB copies are kept');
        assert.equal(r2.objects.size, 4);
        const media = (await request('/api/catalog/products/moving-panel')).body.data.media;
        assert.ok(media.every(entry => entry.url.startsWith('https://img.shop.test/products/')), 'the product now points at the CDN');
        assert.equal((await Product.findById(id).lean()).publicCatalog.media.every(entry => entry.storage.provider === 'r2'), true);

        const again = await migrateImagesToR2({ apply: true, provider, report: () => {} });
        assert.deepEqual(again, { scanned: 3, copied: 0, alreadyDone: 2, skipped: 1, failed: 0, sourceDeleted: 0 });

        const pruned = await migrateImagesToR2({ apply: true, deleteSource: true, provider, report: () => {} });
        assert.equal(pruned.sourceDeleted, 2);
        assert.equal(await ProductImage.countDocuments({ bytes: { $exists: true } }), 1, 'only the skipped old photo still holds bytes');
        assert.ok(await ProductImage.findById(oldId).lean());
        // Photos are still served after the source is gone: the API route redirects to the CDN.
        const served = await ProductImage.findOne({ 'storage.provider': 'r2' }).lean();
        const redirect = await noFollow(`${origin}/api/catalog/products/moving-panel/images/${served._id}`);
        assert.equal(redirect.status, 302);
        const reencode = await import('../scripts/reencode-images.js');
        assert.equal((await reencode.reencodeImages({ apply: true })).failed, 0, 'the re-encode script ignores photos that live in R2');
    });
});

test('if the R2 public URL setting disappears, kept MongoDB copies still serve and no junk redirect is sent', async () => {
    const r2 = fakeR2Fetch(fakeR2Settings);
    const provider = createR2Provider(fakeR2Settings, { fetchImpl: r2.fetchImpl });
    const { migrateImagesToR2 } = await import('../scripts/migrate-images-to-r2.js');
    await withApi('storage_rollback_test', { env: { R2_PUBLIC_BASE_URL: fakeR2Settings.publicBaseUrl } }, async ({ request, ownerCookie, origin }) => {
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const id = (await owner('/api/owner/products', { method: 'POST', body: { name: 'Rollback Panel', category: 'Panels', price: 100 } })).body.data.product.id;
        const form = new FormData();
        form.set('alt', 'a');
        form.set('photo', new Blob([await photo()], { type: 'image/jpeg' }), 'a.jpg');
        assert.equal((await owner(`/api/owner/products/${id}/images`, { method: 'POST', body: form })).status, 201);
        await owner(`/api/owner/products/${id}/publication`, { method: 'PATCH', body: { state: 'published' } });
        await migrateImagesToR2({ apply: true, provider, report: () => {} });
        const record = await ProductImage.findOne({ product: id }).lean();
        const internal = `${origin}/api/catalog/products/rollback-panel/images/${record._id}`;
        assert.equal((await noFollow(internal)).status, 302);

        process.env.R2_PUBLIC_BASE_URL = '';
        try {
            imageCache().clear();
            const detail = (await request('/api/catalog/products/rollback-panel')).body.data.media[0];
            assert.match(detail.url, /^\/api\/catalog\/products\/rollback-panel\/images\/[a-f0-9]{24}\?v=/, 'the product falls back to the API URL');
            const served = await request(detail.url, { raw: true });
            assert.equal(served.status, 200, 'the kept MongoDB copy serves');
            assert.equal((await served.arrayBuffer()).byteLength > 0, true);
            const thumb = await request(detail.thumbnailUrl ?? `${detail.url}&w=600`, { raw: true });
            assert.equal(thumb.status, 200);
            await thumb.arrayBuffer();

            await ProductImage.updateOne({ _id: record._id }, { $unset: { bytes: 1, thumb: 1 } });
            imageCache().clear();
            const gone = await noFollow(internal);
            assert.notEqual(gone.status, 302, 'never a redirect to a missing base URL');
            assert.equal(gone.status, 503, 'without a copy or a base URL the photo is unavailable, not a broken redirect');
        } finally {
            process.env.R2_PUBLIC_BASE_URL = fakeR2Settings.publicBaseUrl;
        }
    });
});
