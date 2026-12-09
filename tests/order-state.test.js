import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { checkoutOrderFilter, paymentStatuses } from '../src/models/orders.model.js';
import { AuditLog } from '../src/models/audit-log.model.js';
import { orderLifecycle } from '../src/services/checkout/order.state.js';
import { defineLifecycle } from '../src/services/lifecycle.js';

let server;
before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
});

const expected = {
    pending_payment: ['pending_payment', 'payment_processing', 'paid', 'canceled'],
    payment_processing: ['pending_payment', 'payment_processing', 'paid', 'canceled'],
    paid: [],
    canceled: []
};

test('the order table lists exactly the payment status changes checkout makes', () => {
    assert.deepEqual(orderLifecycle.transitions, expected);
    assert.deepEqual(Object.keys(orderLifecycle.transitions).sort(), [...paymentStatuses].sort());
    for (const from of paymentStatuses) {
        for (const to of paymentStatuses) {
            assert.equal(orderLifecycle.canTransition(from, to), expected[from].includes(to), `${from} -> ${to}`);
        }
    }
    assert.equal(orderLifecycle.canTransition('unknown', 'paid'), false);
    assert.equal(orderLifecycle.canTransition('toString', 'paid'), false);
    assert.ok(Object.isFrozen(orderLifecycle.transitions.pending_payment));
});

async function reservedOrder(fields = {}) {
    const _id = new mongoose.Types.ObjectId();
    const order = {
        _id, ...checkoutOrderFilter, user: new mongoose.Types.ObjectId(), attemptKey: String(_id),
        status: 'pending_payment', paymentRevision: 3, reservationState: 'reserved', creationState: 'linked', ...fields
    };
    await mongoose.connection.collection('orders').insertOne(order);
    return order;
}
const stored = order => mongoose.connection.collection('orders').findOne({ _id: order._id });

test('a terminal or unlisted change throws before any write', async () => {
    const order = await reservedOrder({ status: 'paid' });
    await assert.rejects(orderLifecycle.transition(order, 'canceled', {}), /order: paid -> canceled is not an allowed transition/);
    assert.equal((await stored(order)).paymentRevision, 3);
});

test('a change is a compare-and-set that moves paymentRevision by exactly 1', async () => {
    const order = await reservedOrder();
    const processing = await orderLifecycle.transition(order, 'payment_processing', { paymentId: 'pay_1' });
    assert.equal(processing.status, 'payment_processing');
    assert.equal(processing.paymentRevision, 4);
    assert.equal(processing.payment.razorpayPaymentId, 'pay_1');

    assert.equal(await orderLifecycle.transition(order, 'paid', { paymentId: 'pay_1' }), null, 'a stale copy loses');
    assert.equal((await stored(order)).status, 'payment_processing');

    const paid = await orderLifecycle.transition(processing, 'paid', {});
    assert.equal(paid.paymentRevision, 5);
    assert.equal(paid.reservationState, 'consumed');
    assert.equal(paid.isPaid, true);
    assert.ok(paid.paidAt instanceof Date);
    assert.equal(paid.payment.razorpayPaymentId, 'pay_1', 'no paymentId keeps the recorded one');
});

test('cancel releases the reservation; a released or unlinked reservation never changes', async () => {
    const canceled = await orderLifecycle.transition(await reservedOrder(), 'canceled', {});
    assert.equal(canceled.reservationState, 'released');

    const released = await reservedOrder({ reservationState: 'released' });
    assert.equal(await orderLifecycle.transition(released, 'canceled', {}), null);
    const creating = await reservedOrder({ creationState: 'creating' });
    assert.equal(await orderLifecycle.transition({ ...creating, creationState: 'linked' }, 'paid', {}), null);
});

test('guards refuse without writing, and an actor records an audit entry', async () => {
    const Thing = mongoose.model('LifecycleThing', new mongoose.Schema({ status: String, ready: Boolean }));
    const lifecycle = defineLifecycle({
        name: 'thing', model: Thing,
        transitions: { open: ['done'], done: [] },
        guards: { done: doc => doc.ready === true },
        match: () => ({}),
        update: (doc, status) => ({ $set: { status } })
    });
    const notReady = (await Thing.create({ status: 'open', ready: false })).toObject();
    assert.equal(await lifecycle.transition(notReady, 'done'), null);
    assert.equal((await Thing.findById(notReady._id).lean()).status, 'open');

    const actor = new mongoose.Types.ObjectId();
    const ready = (await Thing.create({ status: 'open', ready: true })).toObject();
    assert.equal((await lifecycle.transition(ready, 'done', { actor })).status, 'done');
    const entry = await AuditLog.findOne({ targetId: String(ready._id) }).lean();
    assert.equal(entry.action, 'thing.done');
    assert.deepEqual(entry.details, { from: 'open', to: 'done' });
    assert.equal(String(entry.actor), String(actor));

    await lifecycle.transition((await Thing.create({ status: 'open', ready: true })).toObject(), 'done');
    assert.equal(await AuditLog.countDocuments(), 1, 'no actor, no audit entry');
});
