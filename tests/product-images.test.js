import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';
import { Product } from '../src/models/product.models.js';
import { ProductImage } from '../src/models/product-image.model.js';
import { encodeProductImage } from '../src/utils/image-upload.js';
import { newId, withApi } from './helpers/harness.js';

// fetch adds Cache-Control: no-cache to conditional requests, which defeats 304s; a browser revalidation does not.
const conditionalGet = (url, etag) => new Promise((resolve, reject) => {
    http.get(url, { headers: { 'If-None-Match': etag } }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
});

const photo = (width, height, orientation) => {
    const image = sharp({ create: { width, height, channels: 3, background: '#187f80' } });
    return (orientation ? image.withMetadata({ orientation }) : image).jpeg().toBuffer();
};

test('encodeProductImage resizes, rotates, converts to WebP and hashes', async () => {
    const big = await encodeProductImage(await photo(3000, 2000));
    assert.equal(big.mime, 'image/webp');
    const full = await sharp(big.bytes).metadata();
    assert.deepEqual([full.format, full.width, full.height], ['webp', 1600, 1067]);
    assert.equal((await sharp(big.thumb).metadata()).width, 600);
    assert.match(big.hash, /^[a-f0-9]{16}$/);

    const small = await encodeProductImage(await photo(300, 200));
    assert.equal((await sharp(small.bytes).metadata()).width, 300, 'small photos are never enlarged');
    assert.equal((await sharp(small.thumb).metadata()).width, 300);

    const rotated = await sharp((await encodeProductImage(await photo(400, 200, 6))).bytes).metadata();
    assert.deepEqual([rotated.width, rotated.height], [200, 400], 'EXIF orientation is applied');
});

test('product photos are served with versioned caching, ETag and 304', async t => {
    await withApi('product_images_test', {}, async ctx => {
        const { request, ownerCookie, origin } = ctx;
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const created = await owner('/api/owner/products', { method: 'POST', body: { name: 'Cached Panel', category: 'Panels', price: 100 } });
        const id = created.body.data.product.id;
        const form = new FormData();
        form.set('alt', 'Panel');
        form.set('photo', new Blob([await photo(3200, 2400)], { type: 'image/jpeg' }), 'p.jpg');
        const added = await owner(`/api/owner/products/${id}/images`, { method: 'POST', body: form });
        assert.equal(added.status, 201);
        assert.equal((await owner(`/api/owner/products/${id}/publication`, { method: 'PATCH', body: { state: 'published' } })).status, 200);
        const detail = (await request('/api/catalog/products/cached-panel')).body.data;
        const [media] = detail.media;
        assert.match(media.url, /\?v=[a-f0-9]{16}$/);
        assert.equal(media.thumbnailUrl, `${media.url}&w=600`);
        const stored = await ProductImage.findOne({ product: id }).lean();
        assert.equal(stored.mime, 'image/webp');
        assert.equal((await sharp(Buffer.from(stored.bytes.buffer)).metadata()).width, 1600);

        await t.test('the versioned URL is immutable and carries an ETag', async () => {
            const response = await request(media.url, { raw: true });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
            assert.equal(response.headers.get('etag'), `"${stored.hash}"`);
            assert.equal(response.headers.get('content-type'), 'image/webp');
            assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).width, 1600);
        });
        await t.test('a matching If-None-Match answers 304 with no body', async () => {
            const response = await conditionalGet(origin + media.url, `"${stored.hash}"`);
            assert.equal(response.status, 304);
            assert.equal(response.body.length, 0);
            assert.equal(response.headers.etag, `"${stored.hash}"`);
            assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
            assert.equal((await conditionalGet(origin + media.url, '"other"')).status, 200);
            const thumb = await conditionalGet(origin + media.thumbnailUrl, `"${stored.hash}-600"`);
            assert.equal(thumb.status, 304);
            assert.equal((await conditionalGet(origin + media.thumbnailUrl, `"${stored.hash}"`)).status, 200, 'full and thumbnail ETags differ');
        });
        await t.test('?w=600 serves the thumbnail with its own ETag', async () => {
            const response = await request(media.thumbnailUrl, { raw: true });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('etag'), `"${stored.hash}-600"`);
            assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
            assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).width, 600);
        });
        await t.test('an unversioned or stale URL revalidates instead of caching for a year', async () => {
            const path = media.url.split('?')[0];
            for (const url of [path, `${path}?v=${'0'.repeat(16)}`]) {
                const response = await request(url, { raw: true });
                assert.equal(response.status, 200);
                assert.equal(response.headers.get('cache-control'), 'public, no-cache');
                await response.arrayBuffer();
            }
        });
        await t.test('bad query values are rejected', async () => {
            const path = media.url.split('?')[0];
            for (const query of ['?w=100', '?w=abc', '?v=nothex', '?x=1']) assert.equal((await request(path + query)).status, 400, query);
            assert.equal((await request(`/api/catalog/products/cached-panel/images/${newId()}`)).status, 404);
        });
        await t.test('photos stored before re-encoding still serve, hashed on the fly', async () => {
            const original = await photo(100, 100);
            const imageId = (await ProductImage.create({ product: id, bytes: original, mime: 'image/jpeg' }))._id;
            await Product.updateOne({ _id: id }, { $push: { 'publicCatalog.media': {
                imageId, url: `/api/catalog/products/cached-panel/images/${imageId}`, alt: 'old', credit: { name: 'Manly Motorrad' } } } });
            const response = await request(`/api/catalog/products/cached-panel/images/${imageId}?w=600`, { raw: true });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('content-type'), 'image/jpeg');
            assert.match(response.headers.get('etag'), /^"[a-f0-9]{16}"$/);
            assert.equal(response.headers.get('cache-control'), 'public, no-cache');
            await response.arrayBuffer();
            const listed = (await request('/api/catalog/products/cached-panel')).body.data.media.at(-1);
            assert.equal(listed.url, `/api/catalog/products/cached-panel/images/${imageId}`);
            assert.equal(listed.thumbnailUrl, null);
        });
    });
});

test('the re-encode migration is a dry run by default, applies on request and is idempotent', async () => {
    const { reencodeImages } = await import('../scripts/reencode-images.js');
    const { imageSizes } = await import('../scripts/image-sizes.js');
    await withApi('reencode_images_test', {}, async ctx => {
        const { request, ownerCookie } = ctx;
        const created = await request('/api/owner/products', { cookie: ownerCookie, method: 'POST', body: { name: 'Old Panel', category: 'Panels' } });
        const id = created.body.data.product.id;
        const original = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#ff8800' } }).png().toBuffer();
        const imageId = (await ProductImage.create({ product: id, bytes: original, mime: 'image/png' }))._id;
        await Product.updateOne({ _id: id }, { $set: { slug: 'old-panel', 'publicCatalog.media': [{
            imageId, url: `/api/catalog/products/old-panel/images/${imageId}`, alt: 'Old', credit: { name: 'Manly Motorrad' } }] } });

        const before = await imageSizes();
        assert.deepEqual(before.map(row => [row.slug, row.mime, row.bytes, row.thumbBytes]), [['old-panel', 'image/png', original.length, 0]]);

        const dry = await reencodeImages();
        assert.equal(dry.converted, 1);
        assert.equal((await ProductImage.findById(imageId).lean()).mime, 'image/png', 'dry run writes nothing');

        const applied = await reencodeImages({ apply: true });
        assert.equal(applied.converted, 1);
        assert.ok(applied.afterBytes < applied.beforeBytes);
        const stored = await ProductImage.findById(imageId).lean();
        assert.equal(stored.mime, 'image/webp');
        assert.equal((await sharp(Buffer.from(stored.bytes.buffer)).metadata()).width, 1600);
        assert.ok(stored.thumb && stored.hash);
        const product = await Product.findById(id).lean();
        assert.equal(product.publicCatalog.media[0].version, stored.hash);
        assert.equal(String(product.publicCatalog.media[0].imageId), String(imageId), 'the photo id never changes');

        const again = await reencodeImages({ apply: true });
        assert.deepEqual([again.converted, again.skipped], [0, 1]);
    });
});

test('the migration repairs a photo converted before its media version was written', async () => {
    const { reencodeImages } = await import('../scripts/reencode-images.js');
    await withApi('reencode_repair_test', {}, async ctx => {
        const { request, ownerCookie } = ctx;
        const created = await request('/api/owner/products', { cookie: ownerCookie, method: 'POST', body: { name: 'Half Done', category: 'Panels' } });
        const id = created.body.data.product.id;
        const encoded = await encodeProductImage(await photo(2000, 1000));
        const imageId = (await ProductImage.create({ product: id, bytes: encoded.bytes, thumb: encoded.thumb, hash: encoded.hash, mime: encoded.mime }))._id;
        await Product.updateOne({ _id: id }, { $set: { slug: 'half-done', 'publicCatalog.media': [{
            imageId, url: `/api/catalog/products/half-done/images/${imageId}`, alt: 'x', credit: { name: 'Manly Motorrad' } }] } });
        const totals = await reencodeImages({ apply: true });
        assert.deepEqual([totals.converted, totals.skipped], [0, 1]);
        assert.equal((await Product.findById(id).lean()).publicCatalog.media[0].version, encoded.hash);
    });
});
