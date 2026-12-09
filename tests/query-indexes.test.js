import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Order, checkoutOrderFilter } from '../src/models/orders.model.js';
import { Refund } from '../src/models/refund.model.js';

// Owner and after-sales lists filter on rare values (a status the owner is
// working through, one request's refunds). Each must read an index that also
// serves the sort, not walk the newest-first index or sort in memory.
const rows = 2000;
const newestFirst = { createdAt: -1, _id: -1 };

function stages(plan, out = []) {
    if (!plan) return out;
    out.push(plan.stage === 'IXSCAN' ? `IXSCAN:${plan.indexName}` : plan.stage);
    stages(plan.inputStage, out);
    for (const child of plan.inputStages ?? []) stages(child, out);
    return out;
}

async function plan(query) {
    const { queryPlanner, executionStats } = await query.explain('executionStats');
    const chain = stages(queryPlanner.winningPlan.queryPlan ?? queryPlanner.winningPlan);
    return { chain, returned: executionStats.nReturned, examined: executionStats.totalDocsExamined };
}

function assertIndexed({ chain, returned, examined }, index) {
    assert.ok(chain.includes(`IXSCAN:${index}`), `expected ${index}, got ${chain.join(' > ')}`);
    assert.ok(!chain.includes('SORT'), `in-memory sort: ${chain.join(' > ')}`);
    assert.ok(returned > 0, 'the probe must match rows');
    assert.ok(examined <= returned + 1, `read ${examined} documents to return ${returned}`);
}

const ago = i => new Date(Date.now() - i * 60_000);
// Mostly settled history, with a thin slice of the values an owner filters for.
const fulfillment = i => (i % 20 === 1 ? 'packed' : i % 20 === 3 ? 'unfulfilled' : i % 10 === 0 ? null : 'delivered');
const orderStatus = i => (i % 25 === 0 ? 'canceled' : 'paid');

let server;
before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
});

test('owner order filters on status or fulfillment read a matching index in sort order', async () => {
    await Order.createIndexes();
    await Order.collection.insertMany(Array.from({ length: rows }, (_, i) => ({
        ...checkoutOrderFilter, user: new mongoose.Types.ObjectId(), attemptKey: `attempt-${i}`,
        status: orderStatus(i), fulfillment: { status: fulfillment(i) }, createdAt: ago(i)
    })));
    const owner = filter => Order.find({ ...checkoutOrderFilter, ...filter }).sort(newestFirst).limit(31);
    const byFulfillment = 'fulfillment.status_1_createdAt_-1__id_-1';
    assertIndexed(await plan(owner({ status: 'canceled' })), 'status_1_createdAt_-1__id_-1');
    assertIndexed(await plan(owner({ 'fulfillment.status': 'packed' })), byFulfillment);
    assertIndexed(await plan(owner({ 'fulfillment.status': { $in: ['unfulfilled', null] } })), byFulfillment);
    assertIndexed(await plan(owner({ status: 'paid', 'fulfillment.status': 'packed' })), byFulfillment);
});

test('refunds for one after-sales request read the request index in creation order', async () => {
    await Refund.createIndexes();
    const request = new mongoose.Types.ObjectId();
    await Refund.collection.insertMany(Array.from({ length: rows }, (_, i) => ({
        sourceType: 'order', source: new mongoose.Types.ObjectId(), user: new mongoose.Types.ObjectId(),
        request: i % 500 === 7 ? request : i % 3 ? new mongoose.Types.ObjectId() : null,
        amountPaise: 100, method: 'other', status: 'processed', createdAt: ago(i)
    })));
    assertIndexed(await plan(Refund.find({ request }).sort({ createdAt: 1, _id: 1 })), 'request_1_createdAt_1__id_1');
});
