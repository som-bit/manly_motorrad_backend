import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterSalesStatuses } from '../src/models/after-sales-request.model.js';
import { afterSalesLifecycle } from '../src/services/after-sales/after-sales.state.js';

let server;
before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
});

test('a request is decided once, then received and completed; only a requested one is withdrawn', () => {
    assert.deepEqual(afterSalesLifecycle.transitions, {
        requested: ['approved', 'rejected', 'withdrawn', 'completed'],
        approved: ['received'], received: ['completed'], rejected: [], completed: [], withdrawn: []
    });
    assert.deepEqual(Object.keys(afterSalesLifecycle.transitions).sort(), [...afterSalesStatuses].sort());
});

const collection = () => mongoose.connection.collection('aftersalesrequests');
async function request(fields) {
    const doc = {
        _id: new mongoose.Types.ObjectId(), kind: 'return', user: new mongoose.Types.ObjectId(), order: new mongoose.Types.ObjectId(),
        items: [], reason: 'damaged', photoIds: [], status: 'requested', open: true, statusHistory: [], ...fields
    };
    await collection().insertOne(doc);
    return doc;
}

test('a legacy request without a revision moves and counts from 1; open follows the status', async () => {
    const doc = await request({});
    const at = new Date();
    const approved = await afterSalesLifecycle.transition(doc, 'approved', { from: ['requested'], at, set: { resolutionNote: 'ok' } });
    assert.equal(approved.revision, 1);
    assert.equal(approved.open, true);
    assert.equal(approved.resolutionNote, 'ok');
    assert.deepEqual(approved.statusHistory, [{ status: 'approved', at }]);
    assert.equal(await afterSalesLifecycle.transition(doc, 'rejected', { from: ['requested'] }), null, 'the decided request refuses');
    const received = await afterSalesLifecycle.transition(approved, 'received', { from: ['approved'] });
    const completed = await afterSalesLifecycle.transition(received, 'completed', { from: ['received'] });
    assert.equal(completed.open, false);
    assert.equal(completed.revision, 3);
});

test('guards keep cancellations and returns on their own paths', async () => {
    const cancellation = await request({ kind: 'cancellation' });
    assert.equal(await afterSalesLifecycle.transition(cancellation, 'approved', { from: ['requested'] }), null);
    const ret = await request({ kind: 'return' });
    assert.equal(await afterSalesLifecycle.transition(ret, 'completed', { from: ['requested'] }), null);
    assert.equal((await afterSalesLifecycle.transition(cancellation, 'completed', { from: ['requested'] })).status, 'completed');
    assert.equal((await collection().findOne({ _id: ret._id })).status, 'requested');
});

test('an explicit source outside the table throws before writing', async () => {
    const doc = await request({});
    await assert.rejects(afterSalesLifecycle.transition(doc, 'completed', { from: ['approved'] }), /approved -> completed/);
    assert.equal((await collection().findOne({ _id: doc._id })).status, 'requested');
});
