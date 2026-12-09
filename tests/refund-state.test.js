import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { refundStatuses } from '../src/models/refund.model.js';
import { refundLifecycle } from '../src/services/after-sales/refund.state.js';

let server;
before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
});

test('a pending refund settles once; settled refunds only edit reference and note', () => {
    assert.deepEqual(refundLifecycle.transitions, { pending: ['pending', 'processed', 'failed'], processed: ['processed'], failed: ['failed'] });
    assert.deepEqual(Object.keys(refundLifecycle.transitions), refundStatuses);
});

async function refund(fields) {
    const doc = {
        _id: new mongoose.Types.ObjectId(), sourceType: 'order', source: new mongoose.Types.ObjectId(), user: new mongoose.Types.ObjectId(),
        request: null, amountPaise: 100, method: 'other', status: 'pending', ...fields
    };
    await mongoose.connection.collection('refunds').insertOne(doc);
    return doc;
}

test('a legacy refund settles, then a stale copy and a second settle are refused', async () => {
    const doc = await refund({});
    const processedAt = new Date();
    const saved = await refundLifecycle.transition(doc, 'processed', { set: { processedAt, reference: 'R1' } });
    assert.equal(saved.status, 'processed');
    assert.equal(saved.revision, 1);
    assert.deepEqual(saved.processedAt, processedAt);
    assert.equal(await refundLifecycle.transition(doc, 'failed', {}), null, 'stale copy');
    await assert.rejects(refundLifecycle.transition(saved, 'failed', {}), /processed -> failed/);
    const noted = await refundLifecycle.transition(saved, 'processed', { set: { note: 'paid by bank' } });
    assert.equal(noted.note, 'paid by bank');
    assert.equal(noted.revision, 2);
    assert.equal(await refundLifecycle.transition(saved, 'processed', { set: { note: 'x' } }), null, 'concurrent edit loses');
});
