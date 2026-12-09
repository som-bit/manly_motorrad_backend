import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { cancelableCustomOrderStatuses, customOrderStatuses, productionStatuses } from '../src/models/custom-order.model.js';
import { customOrderLifecycle, productionGates, stageLifecycles } from '../src/services/custom-orders/custom-order.state.js';

let server;
before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
});

test('the custom order table: advance, one production step at a time, cancel until shipped', () => {
    assert.deepEqual(Object.keys(customOrderLifecycle.transitions), customOrderStatuses);
    const sequence = ['accepted', ...productionStatuses];
    for (const from of customOrderStatuses) {
        for (const to of customOrderStatuses) {
            const allowed = (from === 'awaiting_advance' && to === 'accepted') ||
                (sequence.includes(from) && sequence.indexOf(to) === sequence.indexOf(from) + 1) ||
                (to === 'canceled' && cancelableCustomOrderStatuses.includes(from));
            assert.equal(customOrderLifecycle.canTransition(from, to), allowed, `${from} -> ${to}`);
        }
    }
});

test('the stage table and the sources a capture or authorization matches', () => {
    for (const lifecycle of Object.values(stageLifecycles)) {
        assert.deepEqual(lifecycle.transitions, {
            unpaid: ['creating'], creating: ['awaiting_payment', 'unpaid'],
            awaiting_payment: ['processing', 'paid'], processing: ['paid', 'awaiting_payment'], paid: [], not_required: []
        });
        assert.deepEqual(lifecycle.sources.paid, ['awaiting_payment', 'processing']);
        assert.deepEqual(lifecycle.sources.processing, ['awaiting_payment']);
    }
});

const collection = () => mongoose.connection.collection('customorders');
async function customOrder(fields) {
    const doc = {
        _id: new mongoose.Types.ObjectId(), user: new mongoose.Types.ObjectId(), enquiry: new mongoose.Types.ObjectId(),
        status: 'accepted', statusHistory: [], updatedAt: new Date(),
        payments: { advance: { amountPaise: 100, state: 'paid' }, balance: { amountPaise: 100, state: 'unpaid' } }, ...fields
    };
    await collection().insertOne(doc);
    return doc;
}

test('a legacy order without a revision changes once and then counts from 1', async () => {
    const order = await customOrder({});
    const at = new Date();
    const saved = await customOrderLifecycle.transition(order, 'in_production', { at, match: productionGates('in_production') });
    assert.equal(saved.status, 'in_production');
    assert.equal(saved.revision, 1);
    assert.deepEqual(saved.statusHistory.at(-1), { status: 'in_production', at });
    assert.equal(await customOrderLifecycle.transition(order, 'canceled', { at }), null, 'the pre-change copy is stale');
});

test('a stale revision or an unsettled balance blocks the change', async () => {
    const order = await customOrder({ status: 'ready_for_dispatch', revision: 4 });
    assert.equal(await customOrderLifecycle.transition({ ...order, revision: 3 }, 'canceled', { at: new Date() }), null);
    assert.equal(await customOrderLifecycle.transition(order, 'shipped', { at: new Date(), match: productionGates('shipped') }), null);
    await collection().updateOne({ _id: order._id }, { $set: { 'payments.balance.state': 'not_required' } });
    const shipped = await customOrderLifecycle.transition(order, 'shipped', { at: new Date(), match: productionGates('shipped') });
    assert.equal(shipped.revision, 5);
});

test('a captured advance accepts the order; a stale read still applies the capture once', async () => {
    const order = await customOrder({
        status: 'awaiting_advance', revision: 0,
        payments: { advance: { amountPaise: 100, state: 'processing' }, balance: { amountPaise: 100, state: 'unpaid' } }
    });
    const staleRead = { ...order, payments: { ...order.payments, advance: { ...order.payments.advance, state: 'awaiting_payment' } } };
    const at = new Date();
    const paid = await stageLifecycles.advance.transition(staleRead, 'paid', { anyFrom: true, at, set: { razorpayPaymentId: 'pay_1', paidAt: at } });
    assert.equal(paid.payments.advance.state, 'paid');
    assert.equal(paid.status, 'accepted');
    assert.equal(paid.revision, 1);
    assert.deepEqual(paid.statusHistory, [{ status: 'accepted', at }]);
    assert.equal(await stageLifecycles.advance.transition(staleRead, 'paid', { anyFrom: true, at, set: {} }), null, 'applies once');
});

test('a balance capture never touches the order status and never lands on a canceled order', async () => {
    const order = await customOrder({
        payments: { advance: { amountPaise: 100, state: 'paid' }, balance: { amountPaise: 100, state: 'awaiting_payment' } }
    });
    const saved = await stageLifecycles.balance.transition(order, 'paid', { anyFrom: true, set: { paidAt: new Date() } });
    assert.equal(saved.status, 'accepted');
    assert.equal(saved.revision, undefined, 'a stage change is not a status change');

    const canceled = await customOrder({
        status: 'canceled',
        payments: { advance: { amountPaise: 100, state: 'paid' }, balance: { amountPaise: 100, state: 'awaiting_payment' } }
    });
    assert.equal(await stageLifecycles.balance.transition(canceled, 'processing', { anyFrom: true, set: {} }), null);
});
