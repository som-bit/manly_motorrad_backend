import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { Categories } from '../src/models/categories.model.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { Coupon } from '../src/models/coupon.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { assertLogsClean, assertOwnerGuards, code, newId, password, testEnv, withApi } from './helpers/harness.js';

const hmac = (message, secret) => createHmac('sha256', secret).update(message).digest('hex');
const day = 86_400_000;

test('coupons and offers are validated server-side in the checkout quote', async t => {
    await withApi('coupons_test', { replSet: true }, async ctx => {
        const { request, ownerCookie, customerCookie, customer, origin, razorpay } = ctx;
        const tanks = await Categories.create({ name: 'Tanks' });
        const fenders = await Categories.create({ name: 'Fenders' });
        const make = (slug, category, amount) => Product.create({
            name: slug, slug, category: category._id, price: amount, stock: 20, publicationState: 'published',
            publicCatalog: { name: slug, category: category._id, availability: 'in_stock', price: { amount, currency: 'INR' } }
        });
        const tank = await make('tank-cover', tanks, 10000);
        await make('rear-fender', fenders, 2000);
        const owner = (method, path, body) => request(path, { method, body, cookie: ownerCookie });
        const address = {
            recipientName: 'Coupon Rider', phone: '9876543210', addressLine1: '1 Test Street', locality: 'Indiranagar',
            cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560038'
        };
        const addressFor = async cookie => (await request('/api/users/me/addresses', { method: 'POST', cookie, body: address })).body.data.addresses[0].id;
        const addressId = await addressFor(customerCookie);
        const setCart = (slug, quantity, cookie = customerCookie) => request(`/api/users/me/cart/${slug}`, { method: 'PUT', cookie, body: { quantity } });
        const quote = (couponCode, cookie = customerCookie, id = addressId) =>
            request('/api/users/me/checkout/quote', { method: 'POST', cookie, body: { addressId: id, couponCode } });
        const createCoupon = async body => {
            const response = await owner('POST', '/api/owner/coupons', body);
            assert.equal(response.status, 201, JSON.stringify(response.body));
            return response.body.data.coupon;
        };
        await setCart('tank-cover', 1);
        await setCart('rear-fender', 2);

        await t.test('the owner creates, lists and edits coupons with strict validation', async () => {
            await AuthRateLimit.deleteMany({});
            await assertOwnerGuards(ctx, '/api/owner/coupons');
            await assertOwnerGuards(ctx, '/api/owner/coupons', { method: 'POST', body: { code: 'X10', kind: 'percent', value: 10 } });
            for (const body of [
                {}, { code: 'AB', kind: 'percent', value: 10 }, { code: 'GOOD', kind: 'bogo', value: 1 },
                { code: 'GOOD', kind: 'percent', value: 0 }, { code: 'GOOD', kind: 'percent', value: 101 }, { code: 'GOOD', kind: 'fixed', value: 50 },
                { code: 'GOOD', kind: 'fixed', value: 1000, maxDiscountPaise: 100 }, { code: 'GOOD', kind: 'percent', value: 5, usageLimit: 0 },
                { code: 'GOOD', kind: 'percent', value: 5, startsAt: '2027-01-02T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' },
                { code: 'GOOD', kind: 'percent', value: 5, expiresAt: '2027-01-01' }, { code: 'GOOD', kind: 'percent', value: 5, eligibleProductIds: ['x'] },
                { code: 'GOOD', kind: 'percent', value: 5, eligibleProductIds: [newId()] }, { code: 'GOOD', kind: 'percent', value: 5, usedCount: 3 }
            ]) {
                assert.equal((await owner('POST', '/api/owner/coupons', body)).status, 400, JSON.stringify(body));
            }
            const created = await createCoupon({ code: 'ride10', kind: 'percent', value: 10, maxDiscountPaise: 50000, description: 'Ten percent off', public: true });
            assert.deepEqual([created.code, created.kind, created.value, created.perCustomerLimit, created.usedCount, created.active],
                ['RIDE10', 'percent', 10, 1, 0, true]);
            assert.equal(code(await owner('POST', '/api/owner/coupons', { code: 'RIDE10', kind: 'fixed', value: 500 })), 'coupon_exists');
            assert.equal((await owner('PATCH', `/api/owner/coupons/${created.id}`, { code: 'OTHER' })).status, 400, 'codes are permanent');
            assert.equal((await owner('PATCH', `/api/owner/coupons/${created.id}`, { value: 50 })).status, 400, 'values are permanent');
            assert.equal((await owner('PATCH', `/api/owner/coupons/${newId()}`, { active: false })).status, 404);
            const edited = await owner('PATCH', `/api/owner/coupons/${created.id}`, { description: 'Ten percent off everything' });
            assert.equal(edited.body.data.coupon.description, 'Ten percent off everything');
            const listed = await request('/api/owner/coupons', { cookie: ownerCookie });
            assert.deepEqual(listed.body.data.coupons.map(coupon => coupon.code), ['RIDE10']);
            assert.equal((await request('/api/owner/coupons?active=maybe', { cookie: ownerCookie })).status, 400);
        });

        await t.test('a percent coupon discounts the subtotal and respects its cap', async () => {
            await AuthRateLimit.deleteMany({});
            const quoted = await quote('ride10');
            assert.equal(quoted.status, 200);
            assert.deepEqual(quoted.body.data, {
                status: 'quoted', reason: null, currency: 'INR', subtotalPaise: 1400000, discountPaise: 50000, shippingPaise: 5000,
                totalPaise: 1355000, coupon: { code: 'RIDE10', kind: 'percent', value: 10, description: 'Ten percent off everything' }
            });
            for (const couponCode of ['x', 'has space', 42]) assert.equal((await quote(couponCode)).status, 400, String(couponCode));
            const unknown = await quote('NOPE-123');
            assert.equal(unknown.status, 409);
            assert.equal(code(unknown), 'coupon_invalid');
        });

        await t.test('dates, activity, minimum spend and eligibility are enforced', async () => {
            await AuthRateLimit.deleteMany({});
            const now = Date.now();
            await createCoupon({ code: 'LATER', kind: 'fixed', value: 10000, public: true, startsAt: new Date(now + day).toISOString() });
            await createCoupon({ code: 'OLD', kind: 'fixed', value: 10000, public: true, expiresAt: new Date(now - day).toISOString() });
            await createCoupon({ code: 'SECRET-OLD', kind: 'fixed', value: 10000, expiresAt: new Date(now - day).toISOString() });
            await createCoupon({ code: 'SECRET-LATER', kind: 'fixed', value: 10000, startsAt: new Date(now + day).toISOString() });
            assert.equal(code(await quote('SECRET-OLD')), 'coupon_invalid', 'private codes do not reveal their window');
            assert.equal(code(await quote('SECRET-LATER')), 'coupon_invalid');
            const paused = await createCoupon({ code: 'PAUSED', kind: 'fixed', value: 10000 });
            await owner('PATCH', `/api/owner/coupons/${paused.id}`, { active: false });
            await createCoupon({ code: 'BIGSPEND', kind: 'fixed', value: 10000, minSubtotalPaise: 5_000_000 });
            await createCoupon({ code: 'TANKS15', kind: 'percent', value: 15, eligibleCategoryIds: [String(tanks._id)] });
            await createCoupon({ code: 'FENDER', kind: 'fixed', value: 99_999_00, eligibleProductIds: [String((await Product.findOne({ slug: 'rear-fender' }))._id)] });
            assert.equal(code(await quote('LATER')), 'coupon_not_started');
            assert.equal(code(await quote('OLD')), 'coupon_expired');
            assert.equal(code(await quote('PAUSED')), 'coupon_invalid');
            assert.equal(code(await quote('BIGSPEND')), 'coupon_min_subtotal');
            assert.equal((await quote('TANKS15')).body.data.discountPaise, 150000, '15% of the tank line only');
            assert.equal((await quote('FENDER')).body.data.discountPaise, 400000, 'a fixed discount never exceeds the eligible lines');
            await createCoupon({ code: 'NOTHING', kind: 'percent', value: 50, eligibleProductIds: [String((await make('unrelated', tanks, 100))._id)] });
            assert.equal(code(await quote('NOTHING')), 'coupon_not_applicable');
        });

        const payWebhook = async razorpayOrderId => {
            const payment = razorpay.pay(razorpayOrderId);
            const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } }, created_at: Date.now() });
            const response = await fetch(origin + '/api/webhooks/razorpay', {
                method: 'POST', body: raw,
                headers: { 'Content-Type': 'application/json', 'X-Razorpay-Event-Id': randomUUID(), 'X-Razorpay-Signature': hmac(raw, testEnv.RAZORPAY_WEBHOOK_SECRET) }
            });
            assert.equal(response.status, 200);
        };
        const pay = (couponCode, expectedTotalPaise, cookie = customerCookie, id = addressId) => request('/api/users/me/checkout/payment', {
            method: 'POST', cookie, body: { addressId: id, expectedTotalPaise, attemptKey: randomUUID(), couponCode }
        });

        await t.test('checkout charges the discounted total and records the coupon on the order', async () => {
            await AuthRateLimit.deleteMany({});
            const started = await pay('RIDE10', 1355000);
            assert.equal(started.status, 201);
            const order = started.body.data.order;
            assert.deepEqual([order.subtotalPaise, order.discountPaise, order.couponCode, order.totalPaise], [1400000, 50000, 'RIDE10', 1355000]);
            assert.equal(started.body.data.razorpay.amountPaise, 1355000);
            assert.equal((await Coupon.findOne({ code: 'RIDE10' }).lean()).usedCount, 1);
            await payWebhook(started.body.data.razorpay.razorpayOrderId);
            const detail = await request(`/api/users/me/orders/${order.id}`, { cookie: customerCookie });
            assert.deepEqual([detail.body.data.order.status, detail.body.data.order.discountPaise], ['paid', 50000]);

            await setCart('tank-cover', 1);
            assert.equal(code(await quote('RIDE10')), 'coupon_already_used', 'one use per customer by default');
            const stats = (await request(`/api/owner/coupons/${(await Coupon.findOne({ code: 'RIDE10' }))._id}`, { cookie: ownerCookie })).body.data.coupon;
            assert.deepEqual(stats.redemptions, { paidOrders: 1, discountPaise: 50000, revenuePaise: 1355000 });
        });

        await t.test('usage limits hold across customers and canceled orders give their use back', async () => {
            await AuthRateLimit.deleteMany({});
            const limited = await createCoupon({ code: 'ONLYONE', kind: 'fixed', value: 1000, usageLimit: 1 });
            await User.create({ username: 'coupons-second', fullname: 'Second Rider', email: 'coupons-second@example.test', password });
            const second = await ctx.login('coupons-second');
            const secondAddress = await addressFor(second);
            await setCart('rear-fender', 1, second);
            const first = await pay('ONLYONE', 1005000 - 1000 + 0, customerCookie);
            assert.equal(first.status, 201, JSON.stringify(first.body));
            assert.equal(code(await quote('ONLYONE', second, secondAddress)), 'coupon_exhausted');
            assert.equal(code(await pay('ONLYONE', 6000, second, secondAddress)), 'coupon_exhausted');
            await request(`/api/users/me/orders/${first.body.data.order.id}/cancel`, { method: 'POST', cookie: customerCookie });
            assert.equal((await Coupon.findById(limited.id).lean()).usedCount, 0);
            const secondQuote = await quote('ONLYONE', second, secondAddress);
            assert.equal(secondQuote.body.data.totalPaise, 200000 - 1000 + 5000);
        });

        await t.test('guests can preview a coupon on their cart', async () => {
            await AuthRateLimit.deleteMany({});
            const added = await request('/api/cart/tank-cover', { method: 'PUT', body: { quantity: 1 } });
            const guest = added.headers.getSetCookie()[0].split(';')[0];
            const preview = await request('/api/cart/quote', { method: 'POST', cookie: guest, body: { pincode: '560038', couponCode: 'TANKS15' } });
            assert.equal(preview.body.data.discountPaise, 150000);
            assert.equal((await request('/api/cart/quote', { method: 'POST', cookie: guest, body: { pincode: '560038', couponCode: '!' } })).status, 400);
        });

        await t.test('the public offers list shows live public coupons only', async () => {
            await AuthRateLimit.deleteMany({});
            const offers = await request('/api/checkout/offers');
            assert.equal(offers.status, 200);
            assert.deepEqual(offers.body.data.offers, [{
                code: 'RIDE10', description: 'Ten percent off everything', kind: 'percent', value: 10, maxDiscountPaise: 50000,
                minSubtotalPaise: 0, expiresAt: null, restricted: false
            }]);
            assert.equal((await request('/api/checkout/offers?all=1')).status, 400);
            assert.equal(String(tank._id).length, 24);
        });

        await t.test('the owner deletes a coupon only when it was never used', async () => {
            await AuthRateLimit.deleteMany({});
            const fresh = await createCoupon({ code: 'NEVERUSED', kind: 'fixed', value: 500 });
            const path = `/api/owner/coupons/${fresh.id}`;
            await assertOwnerGuards(ctx, path, { method: 'DELETE' });
            assert.equal((await owner('DELETE', `/api/owner/coupons/${newId()}`)).status, 404);
            assert.equal((await owner('DELETE', '/api/owner/coupons/nope')).status, 400);
            const deleted = await owner('DELETE', path);
            assert.deepEqual([deleted.status, deleted.body.data.id], [200, fresh.id]);
            assert.equal(await Coupon.countDocuments({ code: 'NEVERUSED' }), 0);
            assert.equal((await owner('DELETE', path)).status, 404);

            const counted = await createCoupon({ code: 'COUNTED', kind: 'fixed', value: 500 });
            await Coupon.updateOne({ _id: counted.id }, { usedCount: 1 });
            assert.equal(code(await owner('DELETE', `/api/owner/coupons/${counted.id}`)), 'coupon_used');
            const cited = await createCoupon({ code: 'CITED', kind: 'fixed', value: 500 });
            await Order.collection.insertOne({ _id: new mongoose.Types.ObjectId(), user: customer._id, status: 'canceled', coupon: { code: 'CITED' } });
            assert.equal(code(await owner('DELETE', `/api/owner/coupons/${cited.id}`)), 'coupon_used', 'a canceled order still cites the code');
            assert.equal(await Coupon.countDocuments({ code: { $in: ['COUNTED', 'CITED'] } }), 2);
            const listed = (await request('/api/owner/coupons', { cookie: ownerCookie })).body.data.coupons;
            assert.equal(listed.find(coupon => coupon.code === 'COUNTED').usedCount, 1, 'the list carries the usage count');
            const off = await owner('PATCH', `/api/owner/coupons/${counted.id}`, { active: false });
            assert.equal(off.body.data.coupon.active, false);
        });

        await t.test('coupon guessing is rate limited per client', async () => {
            await AuthRateLimit.deleteMany({});
            let limited;
            for (let attempt = 0; attempt < 25 && !limited; attempt++) {
                const response = await quote(`GUESS-${attempt}`);
                if (response.status === 429) limited = attempt;
            }
            assert.equal(limited, 20, 'the 21st coupon attempt in the window is refused');
            assert.equal((await quote(undefined)).status, 200, 'quotes without a coupon are not throttled by it');
            await AuthRateLimit.deleteMany({});
        });

        await t.test('coupon codes stay out of logs', () => assertLogsClean(ctx.logged, ['RIDE10', 'TANKS15', 'ONLYONE', '560038']));
    });
});
