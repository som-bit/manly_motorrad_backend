import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHmac, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { Categories } from '../src/models/categories.model.js';
import { Order } from '../src/models/orders.model.js';
import { PaymentEvent } from '../src/models/payment-event.model.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { setRazorpayClientForTests } from '../src/utils/razorpay-checkout.js';
import { sweepExpiredReservations } from '../src/utils/checkout-expiration.js';
import { provisionOwner } from '../scripts/provision-owner.js';

// In-memory stand-in for the Razorpay SDK surface the checkout uses.
function fakeRazorpay() {
    const orders = new Map();
    const payments = new Map();
    let sequence = 0;
    return {
        orders: {
            async all({ receipt } = {}) {
                const items = [...orders.values()].filter(order => receipt === undefined || order.receipt === receipt);
                return { items, count: items.length };
            },
            async create({ amount, currency, receipt, notes }) {
                const order = { id: `order_fake${++sequence}`, amount, currency, receipt, notes, status: 'created' };
                orders.set(order.id, order);
                return order;
            },
            async fetch(id) { return orders.get(id); },
            async fetchPayments(orderId) {
                const items = [...payments.values()].filter(payment => payment.order_id === orderId);
                return { items, count: items.length };
            }
        },
        payments: { async fetch(id) { return payments.get(id); } },
        pay(orderId, status = 'captured', overrides = {}) {
            const order = orders.get(orderId);
            const payment = { id: `pay_fake${++sequence}`, order_id: orderId, amount: order.amount, currency: order.currency, status, ...overrides };
            payments.set(payment.id, payment);
            return payment;
        }
    };
}

const env = {
    NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json',
    RAZORPAY_KEY_ID: 'rzp_test_fixture', RAZORPAY_KEY_SECRET: 'fixture-key-secret-value',
    RAZORPAY_WEBHOOK_SECRET: 'fixture-webhook-secret-value',
    CHECKOUT_SERVICEABLE_PINCODES: '560001', CHECKOUT_FLAT_SHIPPING_PAISE: '5000',
    CHECKOUT_PRICE_MODE: 'final_inr', CHECKOUT_RESERVATION_MINUTES: '30'
};
const hmac = (message, secret) => createHmac('sha256', secret).update(message).digest('hex');

test('checkout, Razorpay payment, order history and owner fulfillment', async t => {
    const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    const keys = [...Object.keys(env), 'STOREFRONT_ORIGINS'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const logged = [];
    const consoleLog = console.log, consoleError = console.error;
    let server;
    try {
        Object.assign(process.env, env);
        console.log = (...args) => logged.push(args.join(' '));
        console.error = (...args) => logged.push(args.join(' '));
        const razorpay = fakeRazorpay();
        setRazorpayClientForTests(razorpay);
        await mongoose.connect(mongo.getUri(), { dbName: 'checkout_orders_test' });

        const password = 'Checkout-fixture-2026';
        const owner = await User.create({ username: 'shop-owner', fullname: 'Shop Owner', email: 'owner@example.test', password });
        await User.create({ username: 'rider-one', fullname: 'Rider One', email: 'rider1@example.test', password });
        await User.create({ username: 'rider-two', fullname: 'Rider Two', email: 'rider2@example.test', password });
        await provisionOwner(String(owner._id));
        const category = await Categories.create({ name: 'Checkout fixtures' });
        const product = await Product.create({
            name: 'Fixture panel', category: category._id, price: 1000, stock: 5,
            slug: 'fixture-panel', publicationState: 'published',
            publicCatalog: { name: 'Fixture panel', category: category._id, availability: 'in_stock', price: { amount: 1000, currency: 'INR' } }
        });
        const stock = async () => (await Product.findById(product._id).lean()).stock;

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;

        const request = async (path, { method = 'GET', body, cookie, headers = {}, csrf = true } = {}) => {
            const h = { ...headers };
            if (method !== 'GET' && csrf) Object.assign(h, { Origin: origin, 'X-Requested-With': 'manly-storefront' });
            if (body !== undefined) h['Content-Type'] = 'application/json';
            if (cookie) h.Cookie = cookie;
            const response = await fetch(origin + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
            return { status: response.status, headers: response.headers, body: await response.json() };
        };
        const login = async loginField => {
            const response = await request('/api/users/login', { method: 'POST', body: { loginField, password } });
            assert.equal(response.status, 200);
            return response.headers.getSetCookie()[0].split(';')[0];
        };
        const webhook = async (event, { signature, eventId = randomUUID() } = {}) => {
            const raw = JSON.stringify(event);
            const response = await fetch(origin + '/api/webhooks/razorpay', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json', 'X-Razorpay-Event-Id': eventId,
                    'X-Razorpay-Signature': signature ?? hmac(raw, env.RAZORPAY_WEBHOOK_SECRET)
                },
                body: raw
            });
            return { status: response.status, headers: response.headers, body: await response.json() };
        };
        const paymentEvent = (event, payment) => ({ event, payload: { payment: { entity: payment } }, created_at: Date.now() });

        const rider = await login('rider-one');
        const otherRider = await login('rider-two');
        const ownerCookie = await login('shop-owner');
        const address = {
            recipientName: 'Fixture Rider', phone: '9876543210', addressLine1: '1 Test Street', locality: 'Test Locality',
            cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560001'
        };
        const created = await request('/api/users/me/addresses', { method: 'POST', cookie: rider, body: address });
        assert.equal(created.status, 201);
        const addressId = created.body.data.addresses[0].id;
        const remote = await request('/api/users/me/addresses', { method: 'POST', cookie: rider, body: { ...address, pincode: '110001' } });
        const remoteAddressId = remote.body.data.addresses.find(entry => entry.pincode === '110001').id;
        const pay = (attemptKey, expectedTotalPaise, cookie = rider) => request('/api/users/me/checkout/payment', {
            method: 'POST', cookie, body: { addressId, expectedTotalPaise, attemptKey }
        });
        const setCart = quantity => request('/api/users/me/cart/fixture-panel', { method: 'PUT', cookie: rider, body: { quantity } });

        let firstOrder, firstProviderOrder;

        await t.test('auth, role and CSRF guards', async () => {
            const quote = { method: 'POST', body: { addressId } };
            assert.equal((await request('/api/users/me/checkout/quote', quote)).status, 401);
            assert.equal((await request('/api/users/me/checkout/quote', { ...quote, cookie: ownerCookie })).status, 403);
            assert.equal((await request('/api/users/me/checkout/quote', { ...quote, cookie: rider, csrf: false })).status, 403);
            assert.equal((await request('/api/users/me/orders')).status, 401);
            assert.equal((await request('/api/users/me/orders', { cookie: ownerCookie })).status, 403);
            assert.equal((await request('/api/owner/orders')).status, 401);
            assert.equal((await request('/api/owner/orders', { cookie: rider })).status, 403);
            const fulfillment = { method: 'PATCH', body: { status: 'packed', expectedUpdatedAt: null } };
            const someId = new mongoose.Types.ObjectId().toString();
            assert.equal((await request(`/api/owner/orders/${someId}/fulfillment`, { ...fulfillment, cookie: rider })).status, 403);
            assert.equal((await request(`/api/owner/orders/${someId}/fulfillment`, { ...fulfillment, cookie: ownerCookie, csrf: false })).status, 403);
        });

        await t.test('quote validates input and prices the cart', async () => {
            const bad = await request('/api/users/me/checkout/quote', { method: 'POST', cookie: rider, body: { addressId: 'nope' } });
            assert.equal(bad.status, 400);
            const missing = await request('/api/users/me/checkout/quote', {
                method: 'POST', cookie: rider, body: { addressId: new mongoose.Types.ObjectId().toString() }
            });
            assert.equal(missing.status, 404);
            const empty = await request('/api/users/me/checkout/quote', { method: 'POST', cookie: rider, body: { addressId } });
            assert.equal(empty.status, 200);
            assert.equal(empty.headers.get('cache-control'), 'no-store');
            assert.deepEqual([empty.body.data.status, empty.body.data.reason], ['unavailable', 'empty_cart']);

            assert.equal((await setCart(2)).status, 200);
            const far = await request('/api/users/me/checkout/quote', { method: 'POST', cookie: rider, body: { addressId: remoteAddressId } });
            assert.equal(far.body.data.reason, 'destination_not_serviceable');
            const quoted = await request('/api/users/me/checkout/quote', { method: 'POST', cookie: rider, body: { addressId } });
            assert.deepEqual(quoted.body.data, {
                status: 'quoted', reason: null, currency: 'INR', subtotalPaise: 200000, shippingPaise: 5000, totalPaise: 205000
            });
        });

        await t.test('payment reserves stock, creates a Razorpay order and is idempotent', async () => {
            const stale = await pay(randomUUID(), 1);
            assert.equal(stale.status, 409);
            assert.equal(stale.body.errors[0].code, 'quote_changed');
            assert.equal((await pay('not-a-uuid', 205000)).status, 400);

            const attemptKey = randomUUID();
            const started = await pay(attemptKey, 205000);
            assert.equal(started.status, 201);
            firstOrder = started.body.data.order;
            firstProviderOrder = started.body.data.razorpay.razorpayOrderId;
            assert.equal(firstOrder.status, 'pending_payment');
            assert.deepEqual(started.body.data.razorpay, {
                keyId: env.RAZORPAY_KEY_ID, razorpayOrderId: firstProviderOrder, amountPaise: 205000, currency: 'INR'
            });
            assert.equal(await stock(), 3);

            const repeat = await pay(attemptKey, 205000);
            assert.equal(repeat.status, 200);
            assert.equal(repeat.body.data.order.id, firstOrder.id);
            assert.equal(repeat.body.data.razorpay.razorpayOrderId, firstProviderOrder);
            assert.equal(await stock(), 3);

            const second = await pay(randomUUID(), 205000);
            assert.equal(second.status, 409);
            assert.equal(second.body.errors[0].code, 'active_order_conflict');
        });

        await t.test('verify checks the signature, ownership and provider payment', async () => {
            const path = `/api/users/me/orders/${firstOrder.id}/verify`;
            const payment = razorpay.pay(firstProviderOrder, 'captured');
            const input = signature => ({ razorpayOrderId: firstProviderOrder, razorpayPaymentId: payment.id, razorpaySignature: signature });
            const valid = hmac(`${firstProviderOrder}|${payment.id}`, env.RAZORPAY_KEY_SECRET);

            assert.equal((await request(path, { method: 'POST', cookie: rider, body: input('xyz') })).status, 400);
            const forged = await request(path, { method: 'POST', cookie: rider, body: input('0'.repeat(64)) });
            assert.equal(forged.status, 400);
            assert.equal(forged.body.errors[0].field, 'razorpaySignature');
            assert.equal((await request(path, { method: 'POST', cookie: otherRider, body: input(valid) })).status, 404);

            const short = razorpay.pay(firstProviderOrder, 'captured', { amount: 100 });
            const mismatch = await request(path, {
                method: 'POST', cookie: rider, body: {
                    razorpayOrderId: firstProviderOrder, razorpayPaymentId: short.id,
                    razorpaySignature: hmac(`${firstProviderOrder}|${short.id}`, env.RAZORPAY_KEY_SECRET)
                }
            });
            assert.equal(mismatch.status, 503);
            assert.equal((await Order.findById(firstOrder.id).lean()).status, 'pending_payment');

            const requestId = randomUUID();
            const verified = await request(path, { method: 'POST', cookie: rider, body: input(valid), headers: { 'X-Request-Id': requestId } });
            assert.equal(verified.status, 200);
            assert.equal(verified.headers.get('x-request-id'), requestId);
            assert.equal(verified.body.data.order.status, 'paid');
            assert.equal(await stock(), 3);
            assert.deepEqual((await request('/api/users/me/cart', { cookie: rider })).body.data.items, []);
        });

        await t.test('customer order history is private to the owner of the order', async () => {
            const list = await request('/api/users/me/orders', { cookie: rider });
            assert.equal(list.status, 200);
            assert.equal(list.headers.get('cache-control'), 'no-store');
            assert.deepEqual(list.body.data.orders.map(order => [order.id, order.status, order.fulfillment.status]),
                [[firstOrder.id, 'paid', 'unfulfilled']]);
            assert.equal((await request('/api/users/me/orders?limit=0', { cookie: rider })).status, 400);
            assert.deepEqual((await request('/api/users/me/orders', { cookie: otherRider })).body.data.orders, []);
            assert.equal((await request(`/api/users/me/orders/${firstOrder.id}`, { cookie: otherRider })).status, 404);
            assert.equal((await request('/api/users/me/orders/not-an-id', { cookie: rider })).status, 400);
            const detail = await request(`/api/users/me/orders/${firstOrder.id}`, { cookie: rider });
            assert.equal(detail.status, 200);
            assert.equal('shippingAddress' in detail.body.data.order, false);
        });

        await t.test('cancel releases stock and a second order is refused while one is active', async () => {
            assert.equal((await setCart(1)).status, 200);
            const attemptKey = randomUUID();
            const started = await pay(attemptKey, 105000);
            assert.equal(started.status, 201);
            assert.equal(await stock(), 2);
            const orderId = started.body.data.order.id;
            assert.equal((await request(`/api/users/me/orders/${orderId}/cancel`, { method: 'POST', cookie: otherRider })).status, 404);
            const canceled = await request(`/api/users/me/orders/${orderId}/cancel`, { method: 'POST', cookie: rider });
            assert.equal(canceled.status, 200);
            assert.equal(canceled.body.data.order.status, 'canceled');
            assert.equal(await stock(), 3);
            const again = await request(`/api/users/me/orders/${orderId}/cancel`, { method: 'POST', cookie: rider });
            assert.equal(again.body.data.order.status, 'canceled');
            assert.equal(await stock(), 3);

            const notPaid = await request(`/api/owner/orders/${orderId}/fulfillment`, {
                method: 'PATCH', cookie: ownerCookie, body: { status: 'packed', expectedUpdatedAt: null }
            });
            assert.equal(notPaid.status, 409);
            assert.equal(notPaid.body.errors[0].code, 'order_not_paid');
        });

        await t.test('webhook verifies its signature, marks orders paid and deduplicates replays', async () => {
            const started = await pay(randomUUID(), 105000);
            assert.equal(started.status, 201);
            const { id: orderId } = started.body.data.order;
            const payment = razorpay.pay(started.body.data.razorpay.razorpayOrderId, 'captured');
            const event = paymentEvent('payment.captured', { id: payment.id, order_id: payment.order_id });

            assert.equal((await webhook(event, { signature: '0'.repeat(64) })).status, 400);
            assert.equal((await webhook(event, { signature: 'not-hex' })).status, 400);
            assert.equal((await Order.findById(orderId).lean()).status, 'pending_payment');

            const eventId = randomUUID();
            const applied = await webhook(event, { eventId });
            assert.equal(applied.status, 200);
            assert.equal(applied.headers.get('cache-control'), 'no-store');
            assert.deepEqual(applied.body.data, { received: true });
            assert.equal((await Order.findById(orderId).lean()).status, 'paid');
            assert.equal(await stock(), 2);
            const events = await PaymentEvent.countDocuments();

            assert.equal((await webhook(event, { eventId })).status, 200);
            assert.equal(await PaymentEvent.countDocuments(), events);
            assert.equal((await Order.findById(orderId).lean()).status, 'paid');
            assert.equal(await stock(), 2);
        });

        await t.test('failed payment keeps the order payable, resume relinks it, and expiry releases stock', async () => {
            assert.equal((await setCart(1)).status, 200);
            const started = await pay(randomUUID(), 105000);
            assert.equal(started.status, 201);
            const { id: orderId } = started.body.data.order;
            const providerOrderId = started.body.data.razorpay.razorpayOrderId;
            assert.equal(await stock(), 1);

            const failed = razorpay.pay(providerOrderId, 'failed');
            assert.equal((await webhook(paymentEvent('payment.failed', { id: failed.id, order_id: providerOrderId }))).status, 200);
            assert.equal((await Order.findById(orderId).lean()).status, 'pending_payment');

            const withBody = await request(`/api/users/me/orders/${orderId}/resume`, { method: 'POST', cookie: rider, body: {} });
            assert.equal(withBody.status, 400);
            const resumed = await request(`/api/users/me/orders/${orderId}/resume`, { method: 'POST', cookie: rider });
            assert.equal(resumed.status, 200);
            assert.equal(resumed.body.data.razorpay.razorpayOrderId, providerOrderId);

            const past = new Date(Date.now() - 60_000);
            await Order.collection.updateOne({ _id: new mongoose.Types.ObjectId(orderId) }, { $set: { expiresAt: past, nextSweepAt: past } });
            await sweepExpiredReservations();
            assert.equal((await Order.findById(orderId).lean()).status, 'canceled');
            assert.equal(await stock(), 2);
        });

        await t.test('owner lists orders and advances fulfillment one step at a time', async () => {
            const list = await request('/api/owner/orders?limit=1', { cookie: ownerCookie });
            assert.equal(list.status, 200);
            assert.equal(list.body.data.orders.length, 1);
            assert.ok(list.body.data.nextCursor);
            const next = await request(`/api/owner/orders?limit=1&cursor=${list.body.data.nextCursor}`, { cookie: ownerCookie });
            assert.notEqual(next.body.data.orders[0].id, list.body.data.orders[0].id);
            assert.equal((await request('/api/owner/orders?cursor=%%%', { cookie: ownerCookie })).status, 400);
            assert.equal((await request('/api/owner/orders?status=shipped', { cookie: ownerCookie })).status, 400);
            const paid = await request('/api/owner/orders?status=paid&fulfillmentStatus=unfulfilled', { cookie: ownerCookie });
            assert.equal(paid.body.data.orders.length, 2);
            assert.ok(paid.body.data.orders.every(order => order.status === 'paid'));

            const detail = await request(`/api/owner/orders/${firstOrder.id}`, { cookie: ownerCookie });
            assert.equal(detail.status, 200);
            assert.equal(detail.body.data.order.shippingAddress.pincode, '560001');
            assert.equal((await request(`/api/owner/orders/${new mongoose.Types.ObjectId()}`, { cookie: ownerCookie })).status, 404);

            const path = `/api/owner/orders/${firstOrder.id}/fulfillment`;
            const patch = body => request(path, { method: 'PATCH', cookie: ownerCookie, body });
            assert.equal((await patch({ status: 'lost', expectedUpdatedAt: null })).status, 400);
            const skip = await patch({ status: 'shipped', expectedUpdatedAt: null });
            assert.equal(skip.status, 409);
            assert.equal(skip.body.errors[0].code, 'invalid_fulfillment_transition');

            const packed = await patch({ status: 'packed', expectedUpdatedAt: null, carrier: 'Fixture Couriers', trackingNumber: 'FX123' });
            assert.equal(packed.status, 200);
            const packedAt = packed.body.data.order.fulfillment.updatedAt;
            assert.equal(packed.body.data.order.fulfillment.status, 'packed');
            const repeat = await patch({ status: 'packed', expectedUpdatedAt: null, carrier: 'Fixture Couriers', trackingNumber: 'FX123' });
            assert.equal(repeat.status, 200);
            assert.equal(repeat.body.data.order.fulfillment.updatedAt, packedAt);
            const stale = await patch({ status: 'shipped', expectedUpdatedAt: null });
            assert.equal(stale.status, 409);
            assert.equal(stale.body.errors[0].code, 'fulfillment_changed');

            const hidden = await request(`/api/users/me/orders/${firstOrder.id}`, { cookie: rider });
            assert.deepEqual([hidden.body.data.order.fulfillment.carrier, hidden.body.data.order.fulfillment.trackingNumber], [null, null]);
            const shipped = await patch({ status: 'shipped', expectedUpdatedAt: packedAt });
            assert.equal(shipped.status, 200);
            const visible = await request(`/api/users/me/orders/${firstOrder.id}`, { cookie: rider });
            assert.deepEqual(visible.body.data.order.fulfillment,
                { ...shipped.body.data.order.fulfillment, carrier: 'Fixture Couriers', trackingNumber: 'FX123' });
            assert.equal(visible.body.data.order.fulfillment.status, 'shipped');
        });

        await t.test('logs carry no secrets, identifiers or personal data', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('webhook.razorpay_applied'), 'debug events are emitted');
            for (const secret of [
                env.RAZORPAY_KEY_SECRET, env.RAZORPAY_WEBHOOK_SECRET, '9876543210', '560001', 'rider1@example.test',
                'Fixture Rider', firstProviderOrder, firstOrder.id, 'pay_fake', 'manly_session', mongo.getUri()
            ]) assert.equal(output.includes(secret), false, 'log output leaked a sensitive value');
        });
    } finally {
        console.log = consoleLog;
        console.error = consoleError;
        setRazorpayClientForTests(null);
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
    }
});
