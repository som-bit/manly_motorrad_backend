import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { AuditLog } from '../src/models/audit-log.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { Review } from '../src/models/reviews.models.js';
import { User } from '../src/models/user.model.js';
import { assertCustomerGuards, assertOwnerGuards, newId, password, withApi } from './helpers/harness.js';

test('reviews: verified purchases, moderation and owner replies', async t => {
    await withApi('reviews_test', {}, async ctx => {
        const { request, ownerCookie, customerCookie, customer, login } = ctx;
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const product = await Product.create({
            name: 'Tank cover', slug: 'tank-cover', category: new mongoose.Types.ObjectId(), price: 1, publicationState: 'published',
            publicCatalog: { name: 'Tank cover', availability: 'in_stock', price: { amount: 1, currency: 'INR' } }
        });
        const other = await User.create({ username: 'reviews-other', fullname: 'Second Rider', email: 'reviews-other@example.test', password });
        const otherCookie = await login('reviews-other');
        await Order.collection.insertOne({
            _id: new mongoose.Types.ObjectId(), checkoutVersion: 1, user: customer._id, attemptKey: randomUUID(), addressId: newId(),
            currency: 'INR', items: [{ product: product._id, name: 'Tank cover', slug: 'tank-cover', quantity: 1, unitPricePaise: 100 }],
            subtotalPaise: 100, discountPaise: 0, shippingPaise: 0, totalPaise: 100, status: 'paid', reservationState: 'consumed',
            createdAt: new Date(), updatedAt: new Date()
        });
        const save = (cookie, body) => request('/api/users/me/reviews/tank-cover', { method: 'PUT', cookie, body });
        const publicList = query => request(`/api/catalog/products/tank-cover/reviews${query ?? ''}`);

        let mine;
        await t.test('a buyer review is verified and another is not', async () => {
            await assertCustomerGuards(ctx, '/api/users/me/reviews/tank-cover', { method: 'PUT', body: { rating: 5 } });
            for (const body of [{ rating: 0 }, { rating: 4.5 }, { rating: 5, comment: 'x'.repeat(1001) }, { rating: 5, extra: 1 }]) {
                assert.equal((await save(customerCookie, body)).status, 400, JSON.stringify(body));
            }
            const requestId = randomUUID();
            const saved = await request('/api/users/me/reviews/tank-cover', {
                method: 'PUT', cookie: customerCookie, body: { rating: 5, comment: 'Perfect fit.' }, headers: { 'X-Request-Id': requestId }
            });
            assert.equal(saved.status, 200);
            assert.equal(saved.headers.get('x-request-id'), requestId);
            mine = saved.body.data.review;
            assert.deepEqual([mine.rating, mine.verifiedPurchase, mine.ownerReply], [5, true, null]);
            const theirs = (await save(otherCookie, { rating: 2, comment: 'Did not buy, still angry.' })).body.data.review;
            assert.equal(theirs.verifiedPurchase, false);
            assert.equal((await save(customerCookie, { rating: 4 })).body.data.review.comment, null, 'a save replaces the review');
            assert.equal((await request('/api/users/me/reviews/missing-part', { method: 'PUT', cookie: customerCookie, body: { rating: 4 } })).status, 404);
        });

        await t.test('the public list shows verified flags and filters', async () => {
            const all = await publicList();
            assert.equal(all.status, 200);
            assert.equal(all.body.data.summary.reviewCount, 2);
            assert.deepEqual(Object.keys(all.body.data.reviews[0]).sort(),
                ['authorName', 'comment', 'createdAt', 'id', 'ownerReply', 'rating', 'updatedAt', 'verifiedPurchase']);
            const verified = await publicList('?verified=true');
            assert.deepEqual(verified.body.data.reviews.map(review => review.id), [mine.id]);
            for (const query of ['?verified=yes', '?page=0', '?limit=101', '?sort=new']) assert.equal((await publicList(query)).status, 400, query);
        });

        let hiddenId;
        await t.test('the owner replies, hides and restores reviews', async () => {
            await assertOwnerGuards(ctx, '/api/owner/reviews');
            const listed = (await owner('/api/owner/reviews')).body.data.reviews;
            assert.equal(listed.length, 2);
            assert.deepEqual(listed[0].product, { id: String(product._id), name: 'Tank cover', slug: 'tank-cover' });
            hiddenId = listed.find(review => !review.verifiedPurchase).id;
            const path = `/api/owner/reviews/${mine.id}`;
            await assertOwnerGuards(ctx, path, { method: 'PATCH', body: { reply: 'Thanks!' } });
            for (const body of [{}, { status: 'deleted' }, { reply: '' }, { reply: 'x'.repeat(1001) }, { pinned: true }]) {
                assert.equal((await owner(path, { method: 'PATCH', body })).status, 400, JSON.stringify(body));
            }
            const replied = await owner(path, { method: 'PATCH', body: { reply: 'Thanks for riding with us.' } });
            assert.equal(replied.body.data.review.ownerReply.text, 'Thanks for riding with us.');
            assert.equal((await owner(`/api/owner/reviews/${hiddenId}`, { method: 'PATCH', body: { status: 'hidden' } })).body.data.review.status, 'hidden');
            const visible = (await publicList()).body.data;
            assert.equal(visible.summary.reviewCount, 1, 'hidden reviews are not counted');
            assert.equal(visible.reviews[0].ownerReply.text, 'Thanks for riding with us.');
            assert.deepEqual((await owner('/api/owner/reviews?status=hidden')).body.data.reviews.map(review => review.id), [hiddenId]);
            assert.equal((await owner('/api/owner/reviews?verified=true&rating=4')).body.data.reviews.length, 1);
            assert.equal((await owner(`/api/owner/reviews?productId=${newId()}`)).body.data.reviews.length, 0);
            for (const query of ['?status=gone', '?rating=6', '?productId=x', '?verified=1']) {
                assert.equal((await owner(`/api/owner/reviews${query}`)).status, 400, query);
            }
            assert.equal((await save(otherCookie, { rating: 3 })).body.data.review.verifiedPurchase, false);
            assert.equal((await Review.findById(hiddenId).lean()).status, 'hidden', 'editing does not unhide a review');
            await owner(path, { method: 'PATCH', body: { reply: null } });
            assert.equal((await publicList()).body.data.reviews[0].ownerReply, null);
            assert.equal((await owner(`/api/owner/reviews/${newId()}`, { method: 'PATCH', body: { status: 'hidden' } })).status, 404);
            assert.equal(await AuditLog.countDocuments({ action: 'review.moderated' }), 3);
        });

        await t.test('reviews stored before moderation count as published', async () => {
            await Review.collection.insertOne({ product: product._id, user: new mongoose.Types.ObjectId(), rating: 3, createdAt: new Date(), updatedAt: new Date() });
            assert.equal((await publicList()).body.data.summary.reviewCount, 2);
            assert.equal((await owner('/api/owner/reviews?status=published')).body.data.reviews.length, 2);
        });

        await t.test('deleting a hidden review and writing again keeps it hidden', async () => {
            const own = cookie => request('/api/users/me/reviews/tank-cover', { cookie });
            assert.equal((await request('/api/users/me/reviews/tank-cover', { method: 'DELETE', cookie: otherCookie })).body.data.review, null);
            assert.equal((await own(otherCookie)).body.data.review, null, 'the author sees it as deleted');
            const rewritten = await save(otherCookie, { rating: 1, comment: 'Back again.' });
            assert.equal(rewritten.status, 200);
            assert.equal((await Review.findOne({ user: other._id }).lean()).status, 'hidden', 'moderation survives delete and re-create');
            const visible = (await publicList()).body.data;
            assert.equal(visible.reviews.some(review => review.comment === 'Back again.'), false);
            assert.deepEqual(visible.summary, { averageRating: 3.5, reviewCount: 2 }, 'the hidden rating is not averaged');
        });

        await t.test('a review its author deleted is never shown or restored', async () => {
            await request('/api/users/me/reviews/tank-cover', { method: 'DELETE', cookie: otherCookie });
            const restore = await owner(`/api/owner/reviews/${hiddenId}`, { method: 'PATCH', body: { status: 'published' } });
            assert.equal(restore.status, 409);
            assert.equal(restore.body.errors[0].code, 'review_deleted_by_author');
            await Review.updateOne({ _id: hiddenId }, { $set: { status: 'published' } });
            try {
                const visible = (await publicList()).body.data;
                assert.deepEqual(visible.summary, { averageRating: 3.5, reviewCount: 2 }, 'deleted reviews are not counted or averaged even if published');
                assert.equal((await owner('/api/owner/reviews?status=published')).body.data.reviews.some(review => review.id === hiddenId), false);
            } finally {
                await Review.updateOne({ _id: hiddenId }, { $set: { status: 'hidden' } });
            }
        });

        await t.test('a customer deletes a published review', async () => {
            assert.equal((await request('/api/users/me/reviews/tank-cover', { method: 'DELETE', cookie: customerCookie })).body.data.review, null);
            assert.equal(await Review.countDocuments({ user: customer._id }), 0);
        });
    });
});

test('an author delete that races an owner hide still leaves the review deleted and hidden', async () => {
    await withApi('reviews_race_test', {}, async ({ request, customerCookie, customer }) => {
        const product = await Product.create({
            name: 'Seat cowl', slug: 'seat-cowl', category: new mongoose.Types.ObjectId(), price: 1, publicationState: 'published',
            publicCatalog: { name: 'Seat cowl', availability: 'in_stock', price: { amount: 1, currency: 'INR' } }
        });
        const path = '/api/users/me/reviews/seat-cowl';
        assert.equal((await request(path, { method: 'PUT', cookie: customerCookie, body: { rating: 2, comment: 'Rattles.' } })).status, 200);
        const { _id } = await Review.findOne({ product: product._id, user: customer._id }).lean();
        const deleteOne = Review.deleteOne.bind(Review);
        // The owner hides the review after the author's delete read it as published.
        const race = mock.method(Review, 'deleteOne', async (...args) => {
            race.mock.restore();
            await Review.collection.updateOne({ _id }, { $set: { status: 'hidden' } });
            return deleteOne(...args);
        });
        try {
            const response = await request(path, { method: 'DELETE', cookie: customerCookie });
            assert.equal(response.status, 200);
            assert.equal(response.body.data.review, null);
        } finally {
            race.mock.restore();
        }
        const stored = await Review.findById(_id).lean();
        assert.deepEqual([stored.status, stored.comment, stored.deletedByAuthorAt instanceof Date], ['hidden', null, true]);
        assert.equal((await request(path, { cookie: customerCookie })).body.data.review, null);

        assert.equal((await request(path, { method: 'PUT', cookie: customerCookie, body: { rating: 3 } })).status, 200);
        await Review.updateOne({ _id }, { $set: { status: 'published' } });
        const neverSettles = mock.method(Review, 'deleteOne', async () => ({ deletedCount: 0 }));
        try {
            const requestId = randomUUID();
            const conflict = await request(path, { method: 'DELETE', cookie: customerCookie, headers: { 'X-Request-Id': requestId } });
            assert.equal(conflict.status, 409);
            assert.deepEqual(conflict.body, { success: false, message: 'Review changed concurrently. Retry the request', errors: [] });
            assert.equal(conflict.headers.get('x-request-id'), requestId);
            assert.equal(neverSettles.mock.callCount(), 3);
        } finally {
            neverSettles.mock.restore();
        }
        assert.equal((await Review.findById(_id).lean()).rating, 3, 'a conflicted delete leaves the review as it was');
    });
});
