import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { enquiryStatuses, openEnquiryStatuses } from '../src/models/enquiry.model.js';
import { enquiryLifecycle, expireOverdueQuotes, liveQuoteChange, quoteTransitions } from '../src/services/custom-orders/enquiry.state.js';

let server;
before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
});

test('open enquiries can be quoted, withdrawn or closed; only a quoted one is decided or expires', () => {
    assert.deepEqual(Object.keys(enquiryLifecycle.transitions).sort(), [...enquiryStatuses].sort());
    for (const from of enquiryStatuses) {
        for (const to of enquiryStatuses) {
            const open = openEnquiryStatuses.includes(from);
            const allowed = (open && ['quoted', 'withdrawn', 'closed'].includes(to)) ||
                (from === 'quoted' && ['accepted', 'declined', 'expired'].includes(to));
            assert.equal(enquiryLifecycle.canTransition(from, to), allowed, `${from} -> ${to}`);
        }
    }
    for (const to of ['withdrawn', 'closed']) assert.deepEqual([...enquiryLifecycle.sources[to]].sort(), [...openEnquiryStatuses].sort());
    for (const to of ['accepted', 'declined', 'expired']) assert.deepEqual(enquiryLifecycle.sources[to], ['quoted']);
});

test('every quote change an enquiry change makes is a quote transition from sent', () => {
    for (const [enquiryTo, quoteTo] of Object.entries(liveQuoteChange)) {
        assert.ok(quoteTransitions.sent.includes(quoteTo), `${enquiryTo} -> quote ${quoteTo}`);
    }
    for (const [from, to] of Object.entries(quoteTransitions)) if (from !== 'sent') assert.deepEqual(to, []);
});

const collection = () => mongoose.connection.collection('enquiries');
const quote = (status, validUntil) => ({
    _id: new mongoose.Types.ObjectId(), status, validUntil, specs: 's', pricePaise: 100000, advancePaise: 50000,
    balancePaise: 50000, leadTime: { minDays: 1, maxDays: 2 }, createdAt: new Date()
});
async function enquiry(fields) {
    const doc = { _id: new mongoose.Types.ObjectId(), user: new mongoose.Types.ObjectId(), status: 'submitted', quotes: [], ...fields };
    await collection().insertOne(doc);
    return doc;
}

test('expiry marks only the overdue sent quote of quoted enquiries', async () => {
    const now = new Date();
    const past = new Date(now - 1000), future = new Date(+now + 60_000);
    const overdue = await enquiry({ status: 'quoted', quotes: [quote('superseded', past), quote('sent', past)] });
    const live = await enquiry({ status: 'quoted', quotes: [quote('sent', future)] });
    const withdrawn = await enquiry({ status: 'withdrawn', quotes: [quote('sent', past)] });
    const result = await expireOverdueQuotes({}, now);
    assert.equal(result.modifiedCount, 1);
    const saved = await collection().findOne({ _id: overdue._id });
    assert.equal(saved.status, 'expired');
    assert.deepEqual(saved.quotes.map(entry => entry.status), ['superseded', 'expired']);
    assert.equal((await collection().findOne({ _id: live._id })).status, 'quoted');
    assert.equal((await collection().findOne({ _id: withdrawn._id })).quotes[0].status, 'sent');
});

test('withdrawing cancels the live quote; a decided or other user\'s enquiry is untouched', async () => {
    const doc = await enquiry({ status: 'quoted', quotes: [quote('superseded', new Date()), quote('sent', new Date())] });
    assert.equal(await enquiryLifecycle.transition({ _id: doc._id }, 'withdrawn', {
        anyFrom: true, match: { user: new mongoose.Types.ObjectId() }
    }), null);
    const saved = await enquiryLifecycle.transition({ _id: doc._id }, 'withdrawn', { anyFrom: true, match: { user: doc.user } });
    assert.equal(saved.status, 'withdrawn');
    assert.deepEqual(saved.quotes.map(entry => entry.status), ['superseded', 'canceled']);
    assert.equal(await enquiryLifecycle.transition({ _id: doc._id }, 'closed', { anyFrom: true, closedReason: 'x' }), null);
});

test('a new quote is a compare-and-set on the status the owner read', async () => {
    const doc = await enquiry({ status: 'declined', quotes: [quote('declined', new Date())] });
    const quotes = [...doc.quotes, quote('sent', new Date(Date.now() + 60_000))];
    assert.equal(await enquiryLifecycle.transition({ ...doc, status: 'expired' }, 'quoted', { quotes }), null);
    const saved = await enquiryLifecycle.transition(doc, 'quoted', { match: { quotes: { $size: 1 } }, quotes });
    assert.equal(saved.status, 'quoted');
    assert.equal(saved.quotes.length, 2);
});
