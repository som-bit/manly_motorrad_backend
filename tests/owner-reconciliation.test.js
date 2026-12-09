import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { CustomOrder } from '../src/models/custom-order.model.js';
import { Order } from '../src/models/orders.model.js';
import { assertCustomerGuards, assertOwnerGuards, withApi } from './helpers/harness.js';

const flaggedAt = new Date('2026-12-01T10:00:00.000Z');

function orderDocument(user, extra = {}) {
    return {
        checkoutVersion: 1, user, attemptKey: randomUUID(), status: 'paid', currency: 'INR',
        subtotalPaise: 100000, shippingPaise: 5000, discountPaise: 0, totalPaise: 105000,
        items: [{ name: 'Tank cover', slug: 'tank-cover', quantity: 1, unitPricePaise: 100000 }],
        deliveryAddress: { recipientName: 'Test Rider', cityOrDistrict: 'Pune' },
        createdAt: new Date(), updatedAt: new Date(), ...extra
    };
}

function customOrderDocument(user, extra) {
    const stage = { state: 'paid', amountPaise: 500000 };
    return {
        enquiry: new mongoose.Types.ObjectId(), user, status: 'in_production', part: 'Tank cover', pricePaise: 1000000,
        bike: { modelName: 'Fixture 650', year: 2024 }, payments: { advance: stage, balance: { ...stage } },
        createdAt: new Date(), updatedAt: new Date(), ...extra
    };
}

test('owner payment-check flag on orders, detail, filter and dashboard', async t => {
    await withApi('owner_reconciliation_test', {}, async ctx => {
        const { request, ownerCookie, customerCookie, customer } = ctx;
        const flagged = new mongoose.Types.ObjectId(), clean = new mongoose.Types.ObjectId(), second = new mongoose.Types.ObjectId();
        await Order.collection.insertMany([
            orderDocument(customer._id, { _id: flagged, reconciliationRequiredAt: flaggedAt, status: 'canceled', createdAt: new Date(Date.now() - 1000) }),
            orderDocument(customer._id, { _id: clean }),
            orderDocument(customer._id, { _id: second, reconciliationRequiredAt: new Date('2026-12-02T10:00:00.000Z'), createdAt: new Date(Date.now() - 2000) })
        ]);
        await CustomOrder.collection.insertMany([
            customOrderDocument(customer._id, { reconciliationRequiredAt: flaggedAt }),
            customOrderDocument(customer._id, { reconciliationRequiredAt: null })
        ]);
        const list = query => request(`/api/owner/orders${query}`, { cookie: ownerCookie });

        await t.test('list and detail carry the flag and its time', async () => {
            const { orders } = (await list('')).body.data;
            const byId = Object.fromEntries(orders.map(order => [order.id, order]));
            assert.deepEqual([byId[flagged].reconciliationRequired, byId[flagged].reconciliationRequiredAt], [true, flaggedAt.toISOString()]);
            assert.deepEqual([byId[clean].reconciliationRequired, byId[clean].reconciliationRequiredAt], [false, null]);
            const detail = await request(`/api/owner/orders/${flagged}`, { cookie: ownerCookie });
            assert.deepEqual([detail.body.data.order.reconciliationRequired, detail.body.data.order.reconciliationRequiredAt], [true, flaggedAt.toISOString()]);
            const cleanDetail = await request(`/api/owner/orders/${clean}`, { cookie: ownerCookie });
            assert.deepEqual([cleanDetail.body.data.order.reconciliationRequired, cleanDetail.body.data.order.reconciliationRequiredAt], [false, null]);
        });

        await t.test('customers never see the flag', async () => {
            const mine = await request('/api/users/me/orders', { cookie: customerCookie });
            assert.equal(mine.status, 200);
            assert.equal(JSON.stringify(mine.body).includes('reconciliation'), false);
        });

        await t.test('?reconciliationRequired=true lists only flagged orders, false only clean ones', async () => {
            const only = await list('?reconciliationRequired=true');
            assert.equal(only.status, 200);
            assert.deepEqual(only.body.data.orders.map(order => order.id), [flagged, second].map(String));
            const none = await list('?reconciliationRequired=false');
            assert.deepEqual(none.body.data.orders.map(order => order.id), [String(clean)]);
            const paged = await list('?reconciliationRequired=true&limit=1');
            assert.equal(paged.body.data.orders.length, 1);
            const next = await list(`?reconciliationRequired=true&limit=1&cursor=${paged.body.data.nextCursor}`);
            assert.deepEqual(next.body.data.orders.map(order => order.id), [String(second)]);
            const combined = await list('?reconciliationRequired=true&status=paid');
            assert.deepEqual(combined.body.data.orders.map(order => order.id), [String(second)]);
            for (const bad of ['yes', '1', 'TRUE', '']) {
                const response = await list(`?reconciliationRequired=${bad}`);
                assert.equal(response.status, 400, bad);
                assert.equal(response.body.errors[0].field, 'reconciliationRequired');
            }
        });

        await t.test('?reconciliationRequired filters owner custom orders the same way', async () => {
            const customList = query => request(`/api/owner/custom-orders${query}`, { cookie: ownerCookie });
            const flaggedOnly = await customList('?reconciliationRequired=true');
            assert.equal(flaggedOnly.status, 200);
            assert.deepEqual(flaggedOnly.body.data.customOrders.map(order => order.reconciliationRequired), [true]);
            assert.deepEqual((await customList('?reconciliationRequired=false')).body.data.customOrders.map(order => order.reconciliationRequired), [false]);
            assert.equal((await customList('')).body.data.customOrders.length, 2);
            assert.equal((await customList('?reconciliationRequired=yes')).status, 400);
        });

        await t.test('the dashboard counts flagged orders and custom orders', async () => {
            const { data } = (await request('/api/owner/dashboard', { cookie: ownerCookie })).body;
            assert.deepEqual(data.needsAttention, { reconciliationRequired: 3 });
            await Order.collection.updateOne({ _id: flagged }, { $unset: { reconciliationRequiredAt: '' } });
            const after = (await request('/api/owner/dashboard', { cookie: ownerCookie })).body.data;
            assert.deepEqual(after.needsAttention, { reconciliationRequired: 2 });
        });

        await t.test('guards still hold', async () => {
            await assertOwnerGuards(ctx, '/api/owner/orders?reconciliationRequired=true');
            await assertOwnerGuards(ctx, '/api/owner/dashboard');
        });
    });
});
