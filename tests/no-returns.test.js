import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { AfterSalesRequest } from '../src/models/after-sales-request.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { code, newId, pngBytes, withApi } from './helpers/harness.js';

const day = 86_400_000;

// Policy: customers cannot return goods. A parcel that never arrives is refunded by the owner.
test('no customer returns: the endpoints are gone and the owner can still refund a lost parcel', async t => {
    await withApi('no_returns_test', { replSet: true }, async ctx => {
        const { request, ownerCookie, customerCookie, customer } = ctx;
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const me = (path, options = {}) => request(path, { cookie: customerCookie, ...options });
        const product = await Product.create({
            name: 'Tank cover', slug: 'tank-cover', category: new mongoose.Types.ObjectId(), price: 1, stock: 3, publicationState: 'published',
            publicCatalog: { name: 'Tank cover', availability: 'in_stock', price: { amount: 1, currency: 'INR' } }
        });
        const order = async fulfillment => {
            const _id = new mongoose.Types.ObjectId();
            await Order.collection.insertOne({
                _id, checkoutVersion: 1, user: customer._id, attemptKey: randomUUID(), addressId: newId(),
                deliveryAddress: { recipientName: 'No Returns Rider', stateOrUnionTerritory: 'Karnataka' }, currency: 'INR',
                items: [{ product: product._id, name: 'Tank cover', slug: 'tank-cover', quantity: 2, unitPricePaise: 500000 }],
                subtotalPaise: 1000000, discountPaise: 0, shippingPaise: 5000, totalPaise: 1005000, status: 'paid', reservationState: 'consumed',
                fulfillment: { status: fulfillment, updatedAt: new Date(Date.now() - (fulfillment === 'delivered' ? day : 0)) },
                createdAt: new Date(), updatedAt: new Date()
            });
            return String(_id);
        };

        await t.test('the customer return endpoints no longer exist', async () => {
            const delivered = await order('delivered');
            const form = new FormData();
            form.set('reason', 'defective');
            form.set('items', JSON.stringify([{ slug: 'tank-cover', quantity: 1 }]));
            form.set('packagingAcknowledged', 'true');
            form.set('photos', new Blob([await pngBytes()], { type: 'image/png' }), 'p.png');
            for (const [method, path, body] of [
                ['GET', `/api/users/me/orders/${delivered}/return-eligibility`], ['POST', `/api/users/me/orders/${delivered}/returns`, form],
                ['GET', '/api/users/me/returns'], ['GET', `/api/users/me/returns/${newId()}`]
            ]) {
                assert.equal((await me(path, { method, body })).status, 404, `${method} ${path}`);
            }
            assert.equal(await AfterSalesRequest.countDocuments(), 0);
        });

        await t.test('the generic request endpoint refuses kind return, however it is sent', async () => {
            for (const fulfillment of ['delivered', 'shipped', 'unfulfilled']) {
                const id = await order(fulfillment);
                const json = await me(`/api/users/me/orders/${id}/after-sales`, { method: 'POST', body: { kind: 'return', reason: 'defective', items: [{ slug: 'tank-cover', quantity: 1 }] } });
                assert.equal(json.status, 409, fulfillment);
                assert.equal(code(json), 'returns_not_accepted');
                const form = new FormData();
                form.set('kind', 'return');
                form.set('reason', 'damaged');
                form.set('photos', new Blob([await pngBytes()], { type: 'image/png' }), 'p.png');
                assert.equal(code(await me(`/api/users/me/orders/${id}/after-sales`, { method: 'POST', body: form })), 'returns_not_accepted');
            }
            assert.equal(await AfterSalesRequest.countDocuments(), 0, 'nothing was stored');
        });

        await t.test('the owner refunds an order whose parcel never arrived, with no request', async () => {
            const lost = await order('shipped');
            const refund = await owner('/api/owner/refunds', { method: 'POST', body: {
                sourceType: 'order', sourceId: lost, amountPaise: 1005000, method: 'razorpay', status: 'processed', reference: 'rfnd_lost_1', note: 'Parcel lost in transit'
            } });
            assert.equal(refund.status, 201);
            assert.equal(refund.body.data.refund.amountPaise, 1005000);
            assert.equal((await Order.findById(lost).select('refundedPaise').lean()).refundedPaise, 1005000);
            const mine = await me('/api/users/me/refunds');
            assert.equal(mine.status, 200);
            assert.equal(mine.body.data.refunds.length, 1);
            assert.equal((await owner('/api/owner/refunds', { method: 'POST', body: {
                sourceType: 'order', sourceId: lost, amountPaise: 1, method: 'razorpay', status: 'pending' } })).status, 409, 'never more than was paid');
        });

        await t.test('return requests created before the policy stay workable for the owner', async () => {
            const delivered = await order('delivered');
            const legacy = new mongoose.Types.ObjectId();
            await AfterSalesRequest.collection.insertOne({
                _id: legacy, kind: 'return', user: customer._id, order: new mongoose.Types.ObjectId(delivered),
                items: [{ product: product._id, name: 'Tank cover', slug: 'tank-cover', quantity: 1 }], reason: 'defective', details: null,
                photoIds: [], returnShippingPaidBy: 'shop', packagingAcknowledged: true, status: 'requested', revision: 0, open: true,
                statusHistory: [{ status: 'requested', at: new Date() }], restocked: false, createdAt: new Date(), updatedAt: new Date()
            });
            const queue = await owner('/api/owner/after-sales?kind=return');
            assert.deepEqual(queue.body.data.requests.map(row => row.id), [String(legacy)]);
            assert.equal((await me(`/api/users/me/after-sales/${legacy}`)).status, 200, 'the customer can still read it');
            assert.equal((await owner(`/api/owner/after-sales/${legacy}/decision`, { method: 'POST', body: { decision: 'approve' } })).body.data.request.status, 'approved');
            assert.equal((await owner(`/api/owner/after-sales/${legacy}/receive`, { method: 'POST', body: { restock: true } })).status, 200);
            assert.equal((await owner(`/api/owner/after-sales/${legacy}/complete`, { method: 'POST', body: { note: 'Closed.' } })).body.data.request.status, 'completed');
        });
    });
});
