import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { checkoutOrderFilter, fulfillmentStatuses } from '../src/models/orders.model.js';
import { fulfillmentLifecycle } from '../src/services/orders/fulfillment.state.js';

let server;
before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
});

test('fulfillment moves one step forward or stays, never back or two steps', () => {
    assert.deepEqual(Object.keys(fulfillmentLifecycle.transitions), fulfillmentStatuses);
    for (const from of fulfillmentStatuses) {
        for (const to of fulfillmentStatuses) {
            const step = fulfillmentStatuses.indexOf(to) - fulfillmentStatuses.indexOf(from);
            assert.equal(fulfillmentLifecycle.canTransition(from, to), step === 0 || step === 1, `${from} -> ${to}`);
        }
    }
});

async function paidOrder(fulfillment) {
    const _id = new mongoose.Types.ObjectId();
    const order = {
        _id, ...checkoutOrderFilter, user: new mongoose.Types.ObjectId(), attemptKey: String(_id),
        status: 'paid', canceledAfterPaymentAt: null, ...(fulfillment !== undefined && { fulfillment })
    };
    await mongoose.connection.collection('orders').insertOne(order);
    return order;
}

test('a legacy order without fulfillment reads as unfulfilled and can be packed', async () => {
    const order = await paidOrder();
    const updatedAt = new Date();
    const saved = await fulfillmentLifecycle.transition(order, 'packed', {
        expectedUpdatedAt: null, fulfillment: { status: 'packed', carrier: null, trackingNumber: null, updatedAt }
    });
    assert.equal(saved.fulfillment.status, 'packed');
    assert.deepEqual(saved.fulfillment.updatedAt, updatedAt);
});

test('a stale expected updatedAt or carrier loses the compare-and-set', async () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const order = await paidOrder({ status: 'packed', carrier: 'A', trackingNumber: null, updatedAt: at });
    const next = { status: 'shipped', carrier: 'A', trackingNumber: 'T1', updatedAt: new Date() };
    assert.equal(await fulfillmentLifecycle.transition(order, 'shipped', { expectedUpdatedAt: new Date(0), fulfillment: next }), null);
    const staleCarrier = { ...order, fulfillment: { ...order.fulfillment, carrier: 'B' } };
    assert.equal(await fulfillmentLifecycle.transition(staleCarrier, 'shipped', { expectedUpdatedAt: at, fulfillment: next }), null);
    const saved = await fulfillmentLifecycle.transition(order, 'shipped', { expectedUpdatedAt: at, fulfillment: next });
    assert.equal(saved.fulfillment.trackingNumber, 'T1');
    assert.equal('attemptKey' in saved, false, 'returns the owner detail projection only');
});

test('an unpaid or canceled-after-payment order never changes fulfillment', async () => {
    const pending = await paidOrder();
    await mongoose.connection.collection('orders').updateOne({ _id: pending._id }, { $set: { status: 'pending_payment' } });
    const next = { status: 'packed', carrier: null, trackingNumber: null, updatedAt: new Date() };
    assert.equal(await fulfillmentLifecycle.transition(pending, 'packed', { expectedUpdatedAt: null, fulfillment: next }), null);
    const canceled = await paidOrder();
    await mongoose.connection.collection('orders').updateOne({ _id: canceled._id }, { $set: { canceledAfterPaymentAt: new Date() } });
    assert.equal(await fulfillmentLifecycle.transition(canceled, 'packed', { expectedUpdatedAt: null, fulfillment: next }), null);
    await assert.rejects(fulfillmentLifecycle.transition(canceled, 'shipped', {}), /unfulfilled -> shipped/);
});
