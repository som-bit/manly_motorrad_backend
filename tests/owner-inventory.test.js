import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { AuditLog } from '../src/models/audit-log.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { ProductImage } from '../src/models/product-image.model.js';
import { StockMovement } from '../src/models/stock-movement.model.js';
import { assertLogsClean, assertOwnerGuards, code, newId, pngBytes, withApi } from './helpers/harness.js';

test('owner inventory: editor, gallery, categories, collections, stock history and thresholds', async t => {
    await withApi('owner_inventory_test', {}, async ctx => {
        const { request, ownerCookie } = ctx;
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const send = (method, path, body, options = {}) => owner(path, { method, body, ...options });
        let draft;

        await t.test('the owner creates draft products with a stable slug', async () => {
            await assertOwnerGuards(ctx, '/api/owner/products', { method: 'POST', body: { name: 'x', category: 'y' } });
            for (const body of [{}, { name: 'Only name' }, { name: '!!!', category: 'Tanks' }, { name: 'A', category: 'B', sku: 'bad sku!' },
                { name: 'A', category: 'B', price: -1 }, { name: 'A', category: 'B', price: 1.234 }, { name: 'A', category: 'B', stock: 3 }]) {
                assert.equal((await send('POST', '/api/owner/products', body)).status, 400, JSON.stringify(body));
            }
            const requestId = randomUUID();
            const created = await send('POST', '/api/owner/products',
                { name: 'Forged Tank Cover', category: 'Tank covers', sku: 'mm-tc-001', price: 18500.5, description: 'Forged carbon.' },
                { headers: { 'X-Request-Id': requestId } });
            assert.equal(created.status, 201);
            assert.equal(created.headers.get('x-request-id'), requestId);
            draft = created.body.data.product;
            assert.deepEqual([draft.slug, draft.publicationState, draft.sku, draft.price, draft.stock, draft.media],
                ['forged-tank-cover', 'draft', 'MM-TC-001', { amount: 18500.5, currency: 'INR' }, 0, []]);
            assert.equal(code(await send('POST', '/api/owner/products', { name: 'Forged tank cover', category: 'X' })), 'slug_taken');
            assert.equal(code(await send('POST', '/api/owner/products', { name: 'Other', category: 'X', sku: 'MM-TC-001' })), 'sku_taken');
            assert.equal((await request('/api/catalog/products/forged-tank-cover')).status, 404, 'drafts stay private');
        });

        const edit = async (body, expected) => {
            const current = expected ?? (await owner(`/api/owner/products/${draft.id}`)).body.data.product.updatedAt;
            return send('PATCH', `/api/owner/products/${draft.id}`, { ...body, expectedUpdatedAt: current });
        };

        await t.test('the editor sets SKU, fitment, specs, featured and threshold with strict validation', async () => {
            const fitment = {
                entries: [
                    { modelName: 'BMW S 1000 RR', years: [2024, 2023, 2023], variant: 'M package' },
                    { modelName: 'BMW M 1000 RR', years: null }
                ],
                notes: 'Check the tank shape before ordering.'
            };
            const specs = {
                weave: 'forged', finish: 'gloss', dimensions: { lengthMm: 520, widthMm: 310.5, heightMm: null, weightGrams: 480 },
                warranty: { months: 12, terms: 'Covers resin defects.' }
            };
            const saved = await edit({ sku: 'MM-TC-002', fitment, specs, featured: true, featuredRank: 2, lowStockThreshold: 3, installationNotes: 'Use 3M tape.' });
            assert.equal(saved.status, 200);
            const product = saved.body.data.product;
            assert.equal(product.sku, 'MM-TC-002');
            assert.deepEqual(product.fitment, {
                status: 'known', notes: fitment.notes, entries: [
                    { model: 'bmw-s-1000-rr', modelName: 'BMW S 1000 RR', years: [2023, 2024], variant: 'M package' },
                    { model: 'bmw-m-1000-rr', modelName: 'BMW M 1000 RR', years: null, variant: null }
                ]
            });
            assert.deepEqual(product.specs, { ...specs, dimensions: { ...specs.dimensions } });
            assert.deepEqual([product.featured, product.featuredRank, product.lowStockThreshold, product.installationNotes],
                [true, 2, 3, 'Use 3M tape.']);

            for (const body of [
                { sku: 'has space' }, { fitment: { entries: 'x' } }, { fitment: { entries: [{ modelName: '' }] } },
                { fitment: { entries: [{ modelName: 'X', years: [1900] }] } }, { fitment: { entries: [], extra: 1 } },
                { specs: { weave: 'woven' } }, { specs: { finish: 'shiny' } }, { specs: { dimensions: { lengthMm: -1 } } },
                { specs: { warranty: { months: 1.5 } } }, { specs: { colour: 'black' } }, { featured: 'yes' },
                { featuredRank: -1 }, { lowStockThreshold: 2.5 }, { model: 'X', fitment: { entries: [] } }
            ]) {
                assert.equal((await edit(body)).status, 400, JSON.stringify(body));
            }
            const other = await send('POST', '/api/owner/products', { name: 'Second Part', category: 'Tank covers', sku: 'MM-OTHER' });
            assert.equal(code(await edit({ sku: 'mm-other' })), 'sku_taken');
            assert.equal((await edit({ sku: null })).body.data.product.sku, null);
            assert.equal((await edit({ sku: 'MM-TC-002' })).status, 200);
            assert.equal(other.status, 201);
        });

        await t.test('the gallery adds, captions, orders and removes photos', async () => {
            const path = `/api/owner/products/${draft.id}/images`;
            const form = async (alt = 'Tank cover, left side', bytes) => {
                const data = new FormData();
                if (alt !== null) data.set('alt', alt);
                data.set('photo', new Blob([bytes ?? await pngBytes()], { type: 'image/png' }), 'photo.png');
                return data;
            };
            await assertOwnerGuards(ctx, path, { method: 'POST', body: await form() });
            assert.equal((await send('POST', path, { alt: 'x' })).status, 415);
            assert.equal((await send('POST', path, await form(null))).status, 400, 'alt is required');
            assert.equal((await send('POST', path, await form('x', Buffer.from('not an image')))).status, 400);
            const first = await send('POST', path, await form('Left side'));
            assert.equal(first.status, 201);
            const second = await send('POST', path, await form('Right side', await pngBytes({ r: 200, g: 0, b: 0 })));
            const media = second.body.data.product.media;
            assert.deepEqual(media.map(entry => entry.alt), ['Left side', 'Right side']);
            assert.match(media[0].url, new RegExp(`^/api/catalog/products/forged-tank-cover/images/${media[0].id}\\?v=[a-f0-9]{16}$`));

            const order = `${path}/order`;
            for (const body of [{ imageIds: [media[0].id] }, { imageIds: [media[0].id, media[0].id] }, { imageIds: [media[0].id, newId()] }, { imageIds: 'x' }]) {
                assert.equal((await send('PUT', order, body)).status, 400, JSON.stringify(body));
            }
            const reordered = await send('PUT', order, { imageIds: [media[1].id, media[0].id] });
            assert.deepEqual(reordered.body.data.product.media.map(entry => entry.alt), ['Right side', 'Left side']);
            assert.equal(reordered.body.data.product.imageUrl, media[1].url, 'the first photo is the cover');

            const captioned = await send('PATCH', `${path}/${media[0].id}`, { alt: 'Left side, studio light' });
            assert.equal(captioned.body.data.product.media[1].alt, 'Left side, studio light');
            assert.equal((await send('PATCH', `${path}/${newId()}`, { alt: 'x' })).status, 404);
            assert.equal((await send('PATCH', `${path}/bad`, { alt: 'x' })).status, 400);

            assert.equal((await request(media[0].url)).status, 404, 'draft photos are private');
            const published = await send('PATCH', `/api/owner/products/${draft.id}/publication`, { state: 'published' });
            assert.equal(published.status, 200);
            const photo = await request(media[0].url, { raw: true });
            assert.equal(photo.status, 200);
            assert.equal(photo.headers.get('content-type'), 'image/webp');
            assert.equal((await sharp(Buffer.from(await photo.arrayBuffer())).metadata()).format, 'webp');

            const removed = await send('DELETE', `${path}/${media[0].id}`);
            assert.deepEqual(removed.body.data.product.media.map(entry => entry.id), [media[1].id]);
            assert.equal(await ProductImage.countDocuments({ _id: media[0].id }), 0);
            assert.equal((await request(media[0].url)).status, 404);
        });

        await t.test('a product holds at most ten photos', async () => {
            const product = await Product.findById(draft.id).lean();
            const filler = Array.from({ length: 9 }, () => ({
                imageId: new mongoose.Types.ObjectId(), url: '/x', alt: 'filler', credit: { name: 'Manly Motorrad', url: null }
            }));
            await Product.updateOne({ _id: draft.id }, { $push: { 'publicCatalog.media': { $each: filler } } });
            const data = new FormData();
            data.set('alt', 'one too many');
            data.set('photo', new Blob([await pngBytes()], { type: 'image/png' }), 'p.png');
            assert.equal(code(await send('POST', `/api/owner/products/${draft.id}/images`, data)), 'too_many_images');
            await Product.updateOne({ _id: draft.id }, { $set: { 'publicCatalog.media': product.publicCatalog.media } });
        });

        await t.test('products whose stored photos lack optional fields still accept, replace and reorder photos', async () => {
            const product = draft;
            const path = `/api/owner/products/${product.id}/images`;
            const before = (await Product.findById(product.id).lean()).publicCatalog.media;
            // The shape catalogue imports and older writes left behind: no imageId and no credit.url.
            await Product.collection.updateOne({ _id: new mongoose.Types.ObjectId(product.id) }, { $set: { 'publicCatalog.media': [
                { url: '/api/catalog/products/forged-tank-cover/image', alt: 'Original', credit: { name: 'Manly Motorrad' } }
            ] } });
            const form = async (alt, color) => {
                const data = new FormData();
                data.set('alt', alt);
                data.set('photo', new Blob([await pngBytes(color)], { type: 'image/png' }), 'photo.png');
                return data;
            };
            const added = await send('POST', path, await form('Second', { r: 0, g: 90, b: 0 }));
            assert.equal(added.status, 201, JSON.stringify(added.body));
            const media = added.body.data.product.media;
            assert.deepEqual(media.map(entry => entry.alt), ['Original', 'Second']);
            const reordered = await send('PUT', `${path}/order`, { imageIds: [media[1].id, media[0].id] });
            assert.equal(reordered.status, 200, JSON.stringify(reordered.body));
            const captioned = await send('PATCH', `${path}/${media[0].id}`, { alt: 'Original, renamed' });
            assert.equal(captioned.status, 200, JSON.stringify(captioned.body));
            const removed = await send('DELETE', `${path}/${media[0].id}`);
            assert.equal(removed.status, 200, JSON.stringify(removed.body));
            assert.deepEqual(removed.body.data.product.media.map(entry => entry.alt), ['Second']);
            await Product.collection.updateOne({ _id: new mongoose.Types.ObjectId(product.id) }, { $set: { 'publicCatalog.media': before } });
            await ProductImage.deleteMany({ product: product.id });
        });

        await t.test('a gallery that changed under an edit is still refused with media_changed', async () => {
            const id = draft.id;
            const before = (await Product.findById(id).lean()).publicCatalog.media;
            const { editableProduct, replaceMedia } = await import('../src/services/catalog/product-media.service.js');
            const stale = await editableProduct(id);
            const data = new FormData();
            data.set('alt', 'Winner');
            data.set('photo', new Blob([await pngBytes()], { type: 'image/png' }), 'photo.png');
            assert.equal((await send('POST', `/api/owner/products/${id}/images`, data)).status, 201);
            await assert.rejects(replaceMedia(stale, [{ url: '/x', alt: 'Loser', credit: { name: 'Manly Motorrad', url: null } }]),
                error => error.errors?.[0]?.code === 'media_changed');
            assert.equal((await Product.findById(id).lean()).publicCatalog.media.length, before.length + 1);
            await Product.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { 'publicCatalog.media': before } });
            await ProductImage.deleteMany({ product: id });
        });

        await t.test('stock changes are recorded in the history; reserved stock is reported separately', async () => {
            const stockPath = `/api/owner/products/${draft.id}/stock`;
            assert.equal((await send('PATCH', stockPath, { stock: 8, expectedStock: 0 })).status, 200);
            assert.equal((await send('PATCH', stockPath, { stock: 6, expectedStock: 8 })).status, 200);
            assert.equal((await send('PATCH', stockPath, { stock: 6, expectedStock: 6 })).status, 200, 'an unchanged count records nothing');
            const history = `/api/owner/products/${draft.id}/stock-history`;
            await assertOwnerGuards(ctx, history);
            const listed = await owner(history);
            assert.equal(listed.status, 200);
            assert.deepEqual(listed.body.data.movements.map(entry => [entry.delta, entry.stockAfter, entry.reason, entry.byOwner]),
                [[-2, 6, 'owner_set', true], [8, 8, 'owner_set', true]]);
            const paged = await owner(`${history}?limit=1`);
            const next = await owner(`${history}?limit=1&cursor=${paged.body.data.nextCursor}`);
            assert.equal(next.body.data.movements[0].delta, 8);
            assert.equal((await owner(`/api/owner/products/${newId()}/stock-history`)).status, 404);
            for (const query of ['?limit=0', '?cursor=***', '?sort=asc']) assert.equal((await owner(history + query)).status, 400, query);

            await Order.collection.insertOne({
                checkoutVersion: 1, user: ctx.customer._id, reservationState: 'reserved', status: 'pending_payment',
                items: [{ product: new mongoose.Types.ObjectId(draft.id), quantity: 2 }], createdAt: new Date()
            });
            const detail = (await owner(`/api/owner/products/${draft.id}`)).body.data.product;
            assert.deepEqual([detail.stock, detail.reservedStock, detail.onHandStock], [6, 2, 8]);
            const listView = (await owner('/api/owner/products?q=MM-TC-002')).body.data.products;
            assert.deepEqual(listView.map(product => product.reservedStock), [2], 'the list searches SKUs and reports reservations');
        });

        await t.test('the low-stock threshold is configurable per store and per product', async () => {
            await assertOwnerGuards(ctx, '/api/owner/settings');
            await assertOwnerGuards(ctx, '/api/owner/settings', { method: 'PATCH', body: { lowStockThreshold: 2 } });
            assert.equal((await owner('/api/owner/settings')).body.data.settings.lowStockThreshold, 5);
            for (const body of [{}, { lowStockThreshold: -1 }, { lowStockThreshold: 'x' }, { supportEmail: 'a@b.co' }]) {
                assert.equal((await send('PATCH', '/api/owner/settings', body)).status, 400, JSON.stringify(body));
            }
            await send('PATCH', `/api/owner/products/${draft.id}`, {
                availability: 'in_stock', expectedUpdatedAt: (await owner(`/api/owner/products/${draft.id}`)).body.data.product.updatedAt
            });
            const lowStock = async () => (await owner('/api/owner/products?lowStock=true')).body.data.products.map(product => product.slug);
            const dashboardCount = async () => (await owner('/api/owner/dashboard')).body.data.sales.lowStockCount;
            assert.deepEqual(await lowStock(), [], 'stock 6 is above the product threshold of 3');
            await edit({ lowStockThreshold: null });
            assert.deepEqual(await lowStock(), [], 'stock 6 is above the store default of 5');
            assert.equal(await dashboardCount(), 0);
            const updated = await send('PATCH', '/api/owner/settings', { lowStockThreshold: 10 });
            assert.equal(updated.body.data.settings.lowStockThreshold, 10);
            assert.deepEqual(await lowStock(), ['forged-tank-cover']);
            assert.equal(await dashboardCount(), 1);
            const publicSettings = (await request('/api/store-settings')).body.data;
            assert.equal(publicSettings.lowStockThreshold, undefined, 'owner settings stay private');
            assert.equal((await owner('/api/owner/products?lowStock=yes')).status, 400);
        });

        let categoryId;
        await t.test('categories: owner CRUD, in-use guard and the public list', async () => {
            await assertOwnerGuards(ctx, '/api/owner/categories');
            await assertOwnerGuards(ctx, '/api/owner/categories', { method: 'POST', body: { name: 'Fairings' } });
            const listed = (await owner('/api/owner/categories')).body.data.categories;
            const tanks = listed.find(category => category.name === 'Tank covers');
            assert.equal(tanks.productCount, 2);
            for (const body of [{}, { name: '' }, { name: '***' }, { name: 'X', parentId: 'bad' }, { name: 'X', sortOrder: -1 }, { name: 'X', colour: 1 }]) {
                assert.equal((await send('POST', '/api/owner/categories', body)).status, 400, JSON.stringify(body));
            }
            const created = await send('POST', '/api/owner/categories', { name: 'Fairings', description: 'Full and half fairings', sortOrder: 2 });
            assert.equal(created.status, 201);
            categoryId = created.body.data.category.id;
            assert.equal(created.body.data.category.slug, 'fairings');
            assert.equal(code(await send('POST', '/api/owner/categories', { name: 'fairings' })), 'category_exists');
            const child = await send('POST', '/api/owner/categories', { name: 'Belly pans', parentId: categoryId });
            assert.equal(child.body.data.category.parentId, categoryId);
            assert.equal((await send('POST', '/api/owner/categories', { name: 'Deep', parentId: child.body.data.category.id })).status, 400);
            const renamed = await send('PATCH', `/api/owner/categories/${categoryId}`, { name: 'Fairing kits' });
            assert.equal(renamed.body.data.category.slug, 'fairing-kits');
            assert.equal((await send('PATCH', `/api/owner/categories/${categoryId}`, {})).status, 400);
            assert.equal((await send('PATCH', `/api/owner/categories/${newId()}`, { name: 'Nope' })).status, 404);
            assert.equal(code(await send('DELETE', `/api/owner/categories/${categoryId}`)), 'category_in_use', 'it has a subcategory');
            assert.equal(code(await send('DELETE', `/api/owner/categories/${tanks.id}`)), 'category_in_use');
            assert.equal((await send('DELETE', `/api/owner/categories/${child.body.data.category.id}`)).status, 200);
            assert.equal((await send('DELETE', `/api/owner/categories/${categoryId}`)).status, 200);
            assert.equal((await send('DELETE', `/api/owner/categories/${categoryId}`)).status, 404);

            const publicList = await request('/api/catalog/categories');
            assert.equal(publicList.status, 200);
            assert.deepEqual(publicList.body.data.categories.map(category => [category.name, category.productCount]), [['Tank covers', 1]],
                'only categories with published products, counting published products');
            assert.equal((await request('/api/catalog/categories?x=1')).status, 400);
        });

        await t.test('collections: owner CRUD, ordered products and public pages', async () => {
            await assertOwnerGuards(ctx, '/api/owner/collections');
            await assertOwnerGuards(ctx, '/api/owner/collections', { method: 'POST', body: { name: 'Track day' } });
            for (const body of [{}, { name: '' }, { name: 'X', published: 'yes' }, { name: 'X', featuredRank: -2 }, { name: 'X', products: [] }]) {
                assert.equal((await send('POST', '/api/owner/collections', body)).status, 400, JSON.stringify(body));
            }
            const created = await send('POST', '/api/owner/collections', { name: 'Track Day', description: 'Race-ready parts' });
            assert.equal(created.status, 201);
            const collection = created.body.data.collection;
            assert.deepEqual([collection.slug, collection.published, collection.productIds], ['track-day', false, []]);
            assert.equal(code(await send('POST', '/api/owner/collections', { name: 'track day' })), 'collection_exists');

            const second = await Product.findOne({ slug: 'second-part' }).lean();
            const productsPath = `/api/owner/collections/${collection.id}/products`;
            for (const body of [{ productIds: [newId()] }, { productIds: [draft.id, draft.id] }, { productIds: ['bad'] }, { productIds: 'x' }]) {
                assert.equal((await send('PUT', productsPath, body)).status, 400, JSON.stringify(body));
            }
            const filled = await send('PUT', productsPath, { productIds: [String(second._id), draft.id] });
            assert.deepEqual(filled.body.data.collection.productIds, [String(second._id), draft.id]);

            assert.equal((await request('/api/catalog/collections/track-day')).status, 404, 'unpublished collections are private');
            const shown = await send('PATCH', `/api/owner/collections/${collection.id}`, { published: true, featured: true, featuredRank: 1, name: 'Track Day Kit' });
            assert.equal(shown.body.data.collection.slug, 'track-day', 'renaming keeps the slug');
            const page = await request('/api/catalog/collections/track-day');
            assert.equal(page.status, 200);
            assert.deepEqual(page.body.data.collection.products.map(product => product.slug), ['forged-tank-cover'],
                'only published products appear, in the owner\'s order');
            const featured = await request('/api/catalog/collections?featured=true');
            assert.deepEqual(featured.body.data.collections, [
                { slug: 'track-day', name: 'Track Day Kit', description: 'Race-ready parts', featured: true, productCount: 1 }
            ]);
            assert.equal((await request('/api/catalog/collections?featured=false')).status, 400);
            assert.equal((await owner(`/api/owner/collections/${collection.id}`)).body.data.collection.name, 'Track Day Kit');
            assert.equal((await send('DELETE', `/api/owner/collections/${collection.id}`)).status, 200);
            assert.equal((await request('/api/catalog/collections/track-day')).status, 404);
            assert.equal((await owner(`/api/owner/collections/${collection.id}`)).status, 404);
        });

        await t.test('featured products lead the default catalogue order and can be filtered', async () => {
            const plain = await send('POST', '/api/owner/products', { name: 'Aaa first by slug', category: 'Tank covers' });
            await send('PATCH', `/api/owner/products/${plain.body.data.product.id}/publication`, { state: 'published' });
            const listed = (await request('/api/catalog/products')).body.data.products;
            assert.deepEqual(listed.map(product => [product.slug, product.featured]), [['forged-tank-cover', true], ['aaa-first-by-slug', false]]);
            assert.deepEqual((await request('/api/catalog/products?featured=true')).body.data.products.map(product => product.slug), ['forged-tank-cover']);
            const detail = (await request('/api/catalog/products/forged-tank-cover')).body.data;
            assert.equal(detail.sku, 'MM-TC-002');
            assert.equal(detail.specs.weave, 'forged');
            assert.equal(detail.fitment.entries.length, 2);
        });

        await t.test('owner writes are audited without personal data', async () => {
            const actions = new Set((await AuditLog.find().lean()).map(entry => entry.action));
            for (const action of ['product.created', 'product.updated', 'product.image_added', 'product.images_reordered', 'product.image_removed',
                'product.stock_set', 'product.publication_set', 'category.created', 'category.deleted', 'collection.created',
                'collection.products_set', 'settings.updated']) {
                assert.ok(actions.has(action), action);
            }
            assert.equal(await StockMovement.countDocuments({ reason: 'owner_set' }), 2);
            assertLogsClean(ctx.logged, ['Forged Tank Cover', 'MM-TC-002', 'Left side', draft.id, 'Use 3M tape']);
        });
    });
});
