import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { reviewStatuses } from '../src/models/reviews.models.js';
import { reviewLifecycle } from '../src/services/after-sales/review.state.js';

let server;
before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
});

test('moderation moves between published and hidden, or keeps the status for a reply edit', () => {
    assert.deepEqual(reviewLifecycle.transitions, { published: ['published', 'hidden'], hidden: ['hidden', 'published'] });
    assert.deepEqual(Object.keys(reviewLifecycle.transitions), reviewStatuses);
});

const collection = () => mongoose.connection.collection('reviews');
async function review(fields) {
    const doc = { _id: new mongoose.Types.ObjectId(), product: new mongoose.Types.ObjectId(), user: new mongoose.Types.ObjectId(), rating: 5, ...fields };
    await collection().insertOne(doc);
    return doc;
}

test('a review stored before moderation (no status) can be hidden and published again', async () => {
    const doc = await review({});
    const hidden = await reviewLifecycle.transition({ _id: doc._id }, 'hidden', { anyFrom: true });
    assert.equal(hidden.status, 'hidden');
    const published = await reviewLifecycle.transition({ _id: doc._id }, 'published', { anyFrom: true, set: { ownerReply: null } });
    assert.equal(published.status, 'published');
});

test('a review its author deleted can be hidden but never published', async () => {
    const doc = await review({ status: 'hidden', deletedByAuthorAt: new Date() });
    assert.equal(await reviewLifecycle.transition({ _id: doc._id }, 'published', { anyFrom: true }), null);
    assert.equal((await reviewLifecycle.transition({ _id: doc._id }, 'hidden', { anyFrom: true })).status, 'hidden');
    assert.equal((await collection().findOne({ _id: doc._id })).status, 'hidden');
});
