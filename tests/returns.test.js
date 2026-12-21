import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { CustomOrder } from '../src/models/custom-order.model.js';
import { Notification } from '../src/models/notification.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { assertCustomerGuards, assertLogsClean, code, newId, password, pngBytes, withApi } from './helpers/harness.js';

const day = 86_400_000;

test('customer returns: eligibility, requests with photos and the owner queue', async t => {
    await withApi('returns_test', { replSet: true }, async ctx => {
        const { request, ownerCookie, customerCookie, customer } = ctx;
        const me = (path, options = {}) => request(path, { cookie: customerCookie, ...options });
        const product = await Product.create({
            name: 'Tank cover', slug: 'tank-cover', category: new mongoose.Types.ObjectId(), price: 1, stock: 3, publicationState: 'published',
            publicCatalog: { name: 'Tank cover', availability: 'in_stock', price: { amount: 1, currency: 'INR' } }
        });
        const order = async ({ fulfillment = 'delivered', daysAgo = 1, user = customer._id } = {}) => {
            const _id = new mongoose.Types.ObjectId();
            await Order.collection.insertOne({
                _id, checkoutVersion: 1, user, attemptKey: randomUUID(), addressId: newId(),
                deliveryAddress: { recipientName: 'Returns Rider', stateOrUnionTerritory: 'Karnataka' }, currency: 'INR',
                items: [{ product: product._id, name: 'Tank cover', slug: 'tank-cover', quantity: 2, unitPricePaise: 500000 }],
                subtotalPaise: 1000000, discountPaise: 0, shippingPaise: 5000, totalPaise: 1005000, status: 'paid', reservationState: 'consumed',
                fulfillment: { status: fulfillment, updatedAt: new Date(Date.now() - (fulfillment === 'delivered' ? daysAgo * day : 0)) },
                createdAt: new Date(), updatedAt: new Date()
            });
            return String(_id);
        };
        const png = async () => new Blob([await pngBytes()], { type: 'image/png' });
        const form = async ({ reason = 'defective', items = [{ slug: 'tank-cover', quantity: 1 }], photos = 1, ack = 'true', comment } = {}) => {
            const data = new FormData();
            if (reason !== null) data.set('reason', reason);
            if (items !== null) data.set('items', JSON.stringify(items));
            if (ack !== null) data.set('packagingAcknowledged', ack);
            if (comment !== undefined) data.set('comment', comment);
            for (let index = 0; index < photos; index++) data.append('photos', await png(), `p${index}.png`);
            return data;
        };
        const returnPath = id => `/api/users/me/orders/${id}/returns`;
        const ask = async (id, options, headers) => me(returnPath(id), { method: 'POST', body: await form(options), headers });

        let first;
        await t.test('a delivered order is eligible and a return is created with the shop paying shipping', async () => {
            await AuthRateLimit.deleteMany({});
            const id = await order({ daysAgo: 2 });
            await assertCustomerGuards(ctx, returnPath(id), { method: 'POST', body: await form() });
            await assertCustomerGuards(ctx, `/api/users/me/orders/${id}/return-eligibility`);
            const eligible = (await me(`/api/users/me/orders/${id}/return-eligibility`)).body.data.eligibility;
            assert.deepEqual([eligible.eligible, eligible.code, eligible.returnShippingPaidBy, eligible.items], [true, null, 'shop',
                [{ name: 'Tank cover', slug: 'tank-cover', orderedQuantity: 2, returnableQuantity: 2 }]]);
            assert.ok(eligible.windowEndsAt > eligible.deliveredAt);
            const requestId = randomUUID();
            const created = await ask(id, { comment: 'Cracked on arrival' }, { 'X-Request-Id': requestId });
            assert.equal(created.status, 201, JSON.stringify(created.body));
            assert.equal(created.headers.get('x-request-id'), requestId);
            first = created.body.data.request;
            assert.deepEqual([first.kind, first.status, first.reason, first.details, first.returnShippingPaidBy, first.packagingAcknowledged, first.photoIds.length],
                ['return', 'requested', 'defective', 'Cracked on arrival', 'shop', true, 1]);
            assert.equal((await me(`/api/users/me/after-sales/${first.id}/photos/${first.photoIds[0]}`, { raw: true })).status, 200);
            const after = (await me(`/api/users/me/orders/${id}/return-eligibility`)).body.data.eligibility;
            assert.deepEqual([after.eligible, after.code, after.items[0].returnableQuantity], [false, 'request_open', 1]);
        });

        await t.test('my returns list and detail show the status; other kinds are not returns', async () => {
            const list = (await me('/api/users/me/returns')).body.data;
            assert.deepEqual(list.requests.map(row => [row.id, row.kind, row.status]), [[first.id, 'return', 'requested']]);
            assert.equal((await me('/api/users/me/returns?status=nope')).status, 400);
            assert.equal((await me(`/api/users/me/returns/${first.id}`)).body.data.request.id, first.id);
            assert.equal((await me(`/api/users/me/returns/${newId()}`)).status, 404);
            const cancelable = await order({ fulfillment: 'packed' });
            const cancellation = await me(`/api/users/me/orders/${cancelable}/after-sales`, { method: 'POST', body: { kind: 'cancellation', reason: 'changed_mind' } });
            assert.equal(cancellation.status, 201);
            assert.equal((await me(`/api/users/me/returns/${cancellation.body.data.request.id}`)).status, 404);
            assert.equal((await me('/api/users/me/returns')).body.data.requests.length, 1);
            await assertCustomerGuards(ctx, '/api/users/me/returns');
        });

        await t.test('the request reaches the owner queue and queues its notification', async () => {
            const queue = (await request('/api/owner/after-sales?kind=return', { cookie: ownerCookie })).body.data.requests;
            assert.deepEqual(queue.map(row => [row.id, row.returnShippingPaidBy]), [[first.id, 'shop']]);
            const owner = (await request(`/api/owner/after-sales/${first.id}`, { cookie: ownerCookie })).body.data.request;
            assert.equal(owner.packagingAcknowledged, true);
            assert.ok(await Notification.exists({ event: 'after_sales.requested', channel: 'email', 'recipient.kind': 'owner' }));
        });

        await t.test('the return window closes after 7 days', async () => {
            await AuthRateLimit.deleteMany({});
            const day8 = await order({ daysAgo: 8 });
            assert.equal(code(await ask(day8)), 'return_window_closed');
            const closed = (await me(`/api/users/me/orders/${day8}/return-eligibility`)).body.data.eligibility;
            assert.deepEqual([closed.eligible, closed.code], [false, 'return_window_closed']);
            assert.equal((await ask(await order({ daysAgo: 6.9 }))).status, 201);
        });

        await t.test('orders not delivered are not returnable', async () => {
            const shipped = await order({ fulfillment: 'shipped' });
            assert.equal(code(await ask(shipped)), 'order_not_delivered');
            assert.equal((await me(`/api/users/me/orders/${shipped}/return-eligibility`)).body.data.eligibility.code, 'order_not_delivered');
        });

        await t.test('custom orders are refused with a clear error', async () => {
            await AuthRateLimit.deleteMany({});
            const custom = await CustomOrder.create({
                user: customer._id, enquiry: new mongoose.Types.ObjectId(), quote: new mongoose.Types.ObjectId(),
                bike: { modelName: 'Ducati Panigale V4', year: 2025 }, part: 'Seat cowl', finish: 'gloss', specs: 'Gloss.',
                pricePaise: 2000000, leadTime: { minDays: 10, maxDays: 20 }, deliveryAddress: {}, status: 'delivered',
                payments: { advance: { amountPaise: 800000, state: 'paid', paidAt: new Date() }, balance: { amountPaise: 1200000, state: 'paid', paidAt: new Date() } }
            });
            const refused = await ask(String(custom._id));
            assert.equal(refused.status, 409);
            assert.equal(code(refused), 'custom_order_not_returnable');
            const eligibility = (await me(`/api/users/me/orders/${custom._id}/return-eligibility`)).body.data.eligibility;
            assert.deepEqual([eligibility.eligible, eligibility.code], [false, 'custom_order_not_returnable']);
        });

        await t.test('photos are required, limited and checked by content', async () => {
            await AuthRateLimit.deleteMany({});
            const id = await order();
            const none = await ask(id, { photos: 0 });
            assert.equal(none.status, 400);
            assert.equal(none.body.errors[0].field, 'photos');
            assert.equal((await ask(id, { photos: 6 })).status, 400);
            const fake = await form({ photos: 0 });
            fake.append('photos', new Blob([Buffer.from('not an image')], { type: 'image/png' }), 'x.png');
            assert.equal((await me(returnPath(id), { method: 'POST', body: fake })).status, 400, 'a text file labeled image/png');
            const big = await form({ photos: 0 });
            big.append('photos', new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: 'image/png' }), 'big.png');
            assert.equal((await me(returnPath(id), { method: 'POST', body: big })).status, 413);
            assert.equal((await me(returnPath(id), { method: 'POST', body: { reason: 'defective' } })).status, 415);
        });

        await t.test('the packaging acknowledgement and the other fields are validated', async () => {
            const id = await order();
            for (const options of [{ ack: null }, { ack: 'false' }, { ack: 'yes' }, { reason: 'changed_mind' }, { reason: null }, { items: null },
                { items: [] }, { comment: 'x'.repeat(1001) }, { items: [{ slug: 'brake-lever', quantity: 1 }] }, { items: [{ slug: 'tank-cover', quantity: 3 }] }]) {
                await AuthRateLimit.deleteMany({});
                assert.equal((await ask(id, options)).status, 400, JSON.stringify(options));
            }
        });

        await t.test('a second request for the same order is rejected, and returned units cannot be returned again', async () => {
            await AuthRateLimit.deleteMany({});
            assert.equal(code(await ask(first.orderId)), 'request_open', 'the order of the first request is still open');
            const id = await order();
            assert.equal((await ask(id, { items: [{ slug: 'tank-cover', quantity: 1 }] })).status, 201);
            assert.equal(code(await ask(id)), 'request_open');
            const request2 = (await me('/api/users/me/returns')).body.data.requests.find(row => row.orderId === id);
            await me(`/api/users/me/after-sales/${request2.id}/withdraw`, { method: 'POST' });
            assert.equal((await ask(id, { items: [{ slug: 'tank-cover', quantity: 2 }] })).status, 201, 'a withdrawn request frees its units');
        });

        await t.test('units already returned cannot exceed what was delivered', async () => {
            await AuthRateLimit.deleteMany({});
            const id = await order();
            const created = await ask(id, { items: [{ slug: 'tank-cover', quantity: 2 }] });
            assert.equal(created.status, 201);
            await request(`/api/owner/after-sales/${created.body.data.request.id}/decision`, { method: 'POST', cookie: ownerCookie, body: { decision: 'reject', note: 'Not covered.' } });
            assert.equal((await ask(id, { items: [{ slug: 'tank-cover', quantity: 2 }] })).status, 201, 'a rejected request frees its units');
            const { AfterSalesRequest } = await import('../src/models/after-sales-request.model.js');
            await AfterSalesRequest.updateMany({ order: id }, { status: 'completed', open: false });
            assert.equal(code(await ask(id, { items: [{ slug: 'tank-cover', quantity: 1 }] })), 'already_returned');
            const eligibility = (await me(`/api/users/me/orders/${id}/return-eligibility`)).body.data.eligibility;
            assert.deepEqual([eligibility.eligible, eligibility.code], [false, 'nothing_returnable']);
        });

        await t.test('another customer cannot see or return my order', async () => {
            await AuthRateLimit.deleteMany({});
            await User.create({ username: 'returns-second', fullname: 'Second Rider', email: 'returns-second@example.test', password });
            const second = await ctx.login('returns-second');
            const mine = await order();
            const asSecond = (path, options = {}) => request(path, { cookie: second, ...options });
            assert.equal((await asSecond(returnPath(mine), { method: 'POST', body: await form() })).status, 404);
            assert.equal((await asSecond(`/api/users/me/orders/${mine}/return-eligibility`)).status, 404);
            assert.equal((await asSecond(`/api/users/me/returns/${first.id}`)).status, 404);
            assert.deepEqual((await asSecond('/api/users/me/returns')).body.data.requests, []);
        });

        await t.test('logs carry no names or comments', () => assertLogsClean(ctx.logged, ['Returns Rider', 'Cracked on arrival']));
    });
});
