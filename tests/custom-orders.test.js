import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHmac, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { CustomOrder } from '../src/models/custom-order.model.js';
import { Enquiry } from '../src/models/enquiry.model.js';
import { PaymentEvent } from '../src/models/payment-event.model.js';
import { Notification } from '../src/models/notification.model.js';
import { User } from '../src/models/user.model.js';
import { setRazorpayClientForTests } from '../src/services/payments/providers/razorpay.provider.js';
import { provisionOwner } from '../scripts/provision-owner.js';
import { fakeRazorpay } from './helpers/razorpay-fake.js';

const env = {
    NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json',
    RAZORPAY_KEY_ID: 'rzp_test_fixture', RAZORPAY_KEY_SECRET: 'fixture-key-secret-value',
    RAZORPAY_WEBHOOK_SECRET: 'fixture-webhook-secret-value'
};
const hmac = (message, secret) => createHmac('sha256', secret).update(message).digest('hex');

test('custom orders: accepted quotes become orders paid by Razorpay advance and balance', async t => {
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
        await mongoose.connect(mongo.getUri(), { dbName: 'custom_orders_test' });
        await Promise.all([AuthRateLimit.init(), Enquiry.init(), CustomOrder.init(), PaymentEvent.init()]);
        const razorpay = fakeRazorpay();
        setRazorpayClientForTests(razorpay);

        const password = 'Custom-order-fixture-2026';
        const owner = await User.create({ username: 'co-owner', fullname: 'Shop Owner', email: 'co-owner@example.test', password });
        const riderUser = await User.create({ username: 'co-rider', fullname: 'Custom Rider', email: 'co-rider@example.test', password });
        await User.create({ username: 'co-other', fullname: 'Other Rider', email: 'co-other@example.test', password });
        await provisionOwner(String(owner._id));

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;

        const request = async (path, { method = 'GET', body, cookie, csrf = true, headers = {} } = {}) => {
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
        const webhook = async (event, eventId = randomUUID()) => {
            const raw = JSON.stringify(event);
            const response = await fetch(origin + '/api/webhooks/razorpay', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Razorpay-Event-Id': eventId, 'X-Razorpay-Signature': hmac(raw, env.RAZORPAY_WEBHOOK_SECRET) },
                body: raw
            });
            return { status: response.status, body: await response.json() };
        };
        const paymentEvent = (event, payment) => ({ event, payload: { payment: { entity: payment } }, created_at: Date.now() });

        const rider = await login('co-rider');
        const otherRider = await login('co-other');
        const ownerCookie = await login('co-owner');
        const address = {
            recipientName: 'Custom Rider', phone: '9988776655', addressLine1: '12 Carbon Street', locality: 'Koramangala',
            cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560034'
        };
        const created = await request('/api/users/me/addresses', { method: 'POST', cookie: rider, body: address });
        const addressId = created.body.data.addresses[0].id;

        const quoted = { specs: 'Forged gloss tank cover, 3K weave edges.', pricePaise: 2000001, leadTime: { minDays: 20, maxDays: 30 },
            validUntil: new Date(Date.now() + 7 * 86400000).toISOString() };
        // Owner quotes a fresh enquiry and the rider accepts it.
        const acceptedOrder = async (quote = quoted) => {
            const enquiry = await Enquiry.create({ user: riderUser._id, bike: { modelName: 'BMW S 1000 RR', modelKey: 'bmw-s-1000-rr', year: 2024 },
                part: 'Tank cover', finish: 'forged_gloss' });
            const sent = await request(`/api/owner/enquiries/${enquiry._id}/quotes`, { method: 'POST', cookie: ownerCookie, body: quote });
            assert.equal(sent.status, 201);
            const quoteId = sent.body.data.enquiry.quotes.at(-1).id;
            const accepted = await request(`/api/users/me/enquiries/${enquiry._id}/quotes/${quoteId}/accept`, { method: 'POST', cookie: rider, body: { addressId } });
            assert.equal(accepted.status, 200);
            return { enquiryId: String(enquiry._id), quoteId, order: accepted.body.data.customOrder };
        };
        const paths = id => ({
            detail: `/api/users/me/custom-orders/${id}`,
            resume: stage => `/api/users/me/custom-orders/${id}/payments/${stage}/resume`,
            verify: stage => `/api/users/me/custom-orders/${id}/payments/${stage}/verify`
        });
        const resume = (id, stage, cookie = rider, options = {}) => request(paths(id).resume(stage), { method: 'POST', cookie, ...options });
        const signed = (orderId, payment) => ({
            razorpayOrderId: orderId, razorpayPaymentId: payment.id, razorpaySignature: hmac(`${orderId}|${payment.id}`, env.RAZORPAY_KEY_SECRET)
        });
        const verify = (id, stage, input, cookie = rider) => request(paths(id).verify(stage), { method: 'POST', cookie, body: input });
        const code = response => response.body.errors?.[0]?.code;

        let main;

        await t.test('accepting a quote creates one custom order with an address snapshot', async () => {
            const { enquiryId, quoteId, order } = await acceptedOrder();
            main = order;
            assert.equal(order.timeline.length, 1);
            assert.equal(order.timeline[0].status, 'awaiting_advance');
            assert.deepEqual({ ...order, id: undefined, createdAt: undefined, updatedAt: undefined, timeline: undefined }, {
                id: undefined, enquiryId, quoteId, status: 'awaiting_advance', bike: { modelName: 'BMW S 1000 RR', year: 2024 },
                part: 'Tank cover', finish: 'forged_gloss', finishNote: null, specs: quoted.specs, currency: 'INR', shippingIncluded: true,
                pricePaise: 2000001, leadTime: { minDays: 20, maxDays: 30 }, paymentTerms: null,
                deliveryAddress: {
                    fullName: 'Custom Rider', phone: '+919988776655', line1: '12 Carbon Street', line2: null, locality: 'Koramangala',
                    landmark: null, city: 'Bengaluru', state: 'Karnataka', pincode: '560034', country: null
                },
                payments: { advance: { amountPaise: 1000001, status: 'unpaid', paidAt: null }, balance: { amountPaise: 1000000, status: 'unpaid', paidAt: null } },
                shipment: null, timeline: undefined, cancellation: null, createdAt: undefined, updatedAt: undefined
            });
            const again = await request(`/api/users/me/enquiries/${enquiryId}/quotes/${quoteId}/accept`, { method: 'POST', cookie: rider, body: { addressId } });
            assert.equal(again.body.data.customOrder.id, order.id);
            assert.equal(await CustomOrder.countDocuments({ enquiry: enquiryId }), 1);

            await request(`/api/users/me/addresses/${addressId}`, { method: 'PATCH', cookie: rider, body: { addressLine1: '99 New Road' } });
            assert.equal((await request(paths(order.id).detail, { cookie: rider })).body.data.customOrder.deliveryAddress.line1, '12 Carbon Street');
            await request(`/api/users/me/addresses/${addressId}`, { method: 'PATCH', cookie: rider, body: { addressLine1: '12 Carbon Street' } });

            await CustomOrder.deleteOne({ _id: order.id });
            const repaired = await request(`/api/users/me/enquiries/${enquiryId}/quotes/${quoteId}/accept`, { method: 'POST', cookie: rider, body: { addressId } });
            assert.equal(repaired.status, 200);
            main = repaired.body.data.customOrder;
            assert.equal(main.status, 'awaiting_advance');

            const paidInFull = await acceptedOrder({ ...quoted, pricePaise: 500000, advancePaise: 500000 });
            assert.deepEqual(paidInFull.order.payments.balance, { amountPaise: 0, status: 'not_required', paidAt: null });
        });

        await t.test('custom orders are visible only to their customer', async () => {
            assert.equal((await request('/api/users/me/custom-orders')).status, 401);
            assert.equal((await request('/api/users/me/custom-orders', { cookie: ownerCookie })).status, 403);
            const list = await request('/api/users/me/custom-orders', { cookie: rider });
            assert.equal(list.status, 200);
            assert.equal(list.headers.get('cache-control'), 'no-store');
            assert.equal(list.body.data.customOrders.length, 2);
            const page = await request('/api/users/me/custom-orders?limit=1', { cookie: rider });
            const next = await request(`/api/users/me/custom-orders?limit=1&cursor=${page.body.data.nextCursor}`, { cookie: rider });
            assert.equal(next.body.data.customOrders[0].id, main.id);
            assert.equal((await request('/api/users/me/custom-orders?status=paid', { cookie: rider })).status, 400);
            assert.deepEqual((await request('/api/users/me/custom-orders', { cookie: otherRider })).body.data.customOrders, []);
            assert.equal((await request(paths(main.id).detail, { cookie: otherRider })).status, 404);
            assert.equal((await request('/api/users/me/custom-orders/nope', { cookie: rider })).status, 400);
            assert.equal((await resume(main.id, 'advance', otherRider)).status, 404);
            assert.equal((await resume(main.id, 'advance', null)).status, 401);
            assert.equal((await resume(main.id, 'advance', rider, { csrf: false })).status, 403);
            assert.equal((await resume(main.id, 'deposit')).status, 400);
            assert.equal((await resume(main.id, 'advance', rider, { body: {} })).status, 400);
        });

        await t.test('the balance cannot be paid before the advance', async () => {
            const early = await resume(main.id, 'balance');
            assert.equal(early.status, 409);
            assert.equal(code(early), 'advance_unpaid');
        });

        await t.test('payments are unavailable without sandbox keys', async () => {
            const key = process.env.RAZORPAY_KEY_ID;
            try {
                process.env.RAZORPAY_KEY_ID = 'rzp_live_fixture';
                assert.equal((await resume(main.id, 'advance')).status, 503);
            } finally {
                process.env.RAZORPAY_KEY_ID = key;
            }
            assert.equal((await CustomOrder.findById(main.id).lean()).payments.advance.state, 'unpaid');
        });

        let advanceOrderId;
        await t.test('resuming the advance creates one Razorpay order and reuses it', async () => {
            const requestId = randomUUID();
            const [first, second] = await Promise.all([
                resume(main.id, 'advance', rider, { headers: { 'X-Request-Id': requestId } }), resume(main.id, 'advance')
            ]);
            assert.equal(first.status, 200);
            assert.equal(first.headers.get('x-request-id'), requestId);
            advanceOrderId = first.body.data.razorpay.razorpayOrderId;
            assert.deepEqual(first.body.data.razorpay, { keyId: env.RAZORPAY_KEY_ID, razorpayOrderId: advanceOrderId, amountPaise: 1000001, currency: 'INR', stage: 'advance' });
            if (second.status === 200) assert.equal(second.body.data.razorpay.razorpayOrderId, advanceOrderId);
            else assert.equal(second.status, 503);
            assert.equal((await resume(main.id, 'advance')).body.data.razorpay.razorpayOrderId, advanceOrderId);
            const remote = (await razorpay.orders.all({ receipt: `co_${main.id}_advance` })).items;
            assert.equal(remote.length, 1);
            assert.deepEqual(remote[0].notes, { kind: 'custom_order', customOrderId: main.id, stage: 'advance' });
        });

        await t.test('verification checks the signature, the payment and the amount', async () => {
            const payment = razorpay.pay(advanceOrderId);
            assert.equal((await verify(main.id, 'advance', {})).status, 400);
            assert.equal((await verify(main.id, 'advance', { ...signed(advanceOrderId, payment), extra: 1 })).status, 400);
            assert.equal((await verify(main.id, 'advance', { ...signed(advanceOrderId, payment), razorpayOrderId: 'order_other' })).status, 400);
            const forged = await verify(main.id, 'advance', { ...signed(advanceOrderId, payment), razorpaySignature: '0'.repeat(64) });
            assert.equal(forged.status, 400);
            assert.equal(forged.body.errors[0].field, 'razorpaySignature');
            assert.equal((await verify(main.id, 'advance', signed(advanceOrderId, payment), otherRider)).status, 404);
            const failed = razorpay.pay(advanceOrderId, 'failed');
            assert.equal((await verify(main.id, 'advance', signed(advanceOrderId, failed))).status, 409);
            const short = razorpay.pay(advanceOrderId, 'captured', { amount: 5000 });
            assert.equal((await verify(main.id, 'advance', signed(advanceOrderId, short))).status, 503);
            assert.equal((await CustomOrder.findById(main.id).lean()).payments.advance.state, 'awaiting_payment');

            const paid = await verify(main.id, 'advance', signed(advanceOrderId, payment));
            assert.equal(paid.status, 200);
            const order = paid.body.data.customOrder;
            assert.equal(order.status, 'accepted');
            assert.equal(order.payments.advance.status, 'paid');
            assert.ok(Date.parse(order.payments.advance.paidAt) > 0);
            assert.equal((await verify(main.id, 'advance', signed(advanceOrderId, payment))).status, 200);
            const settled = await resume(main.id, 'advance');
            assert.equal(settled.body.data.razorpay, null);
        });

        await t.test('the balance moves through authorized, failed and captured webhooks once each', async () => {
            const started = await resume(main.id, 'balance');
            const balanceOrderId = started.body.data.razorpay.razorpayOrderId;
            assert.equal(started.body.data.razorpay.amountPaise, 1000000);
            assert.notEqual(balanceOrderId, advanceOrderId);

            const authorized = razorpay.pay(balanceOrderId, 'authorized');
            assert.equal((await webhook(paymentEvent('payment.authorized', authorized))).status, 200);
            assert.equal((await request(paths(main.id).detail, { cookie: rider })).body.data.customOrder.payments.balance.status, 'processing');
            authorized.status = 'failed';
            assert.equal((await webhook(paymentEvent('payment.failed', authorized))).status, 200);
            assert.equal((await request(paths(main.id).detail, { cookie: rider })).body.data.customOrder.payments.balance.status, 'unpaid');
            assert.equal((await resume(main.id, 'balance')).body.data.razorpay.razorpayOrderId, balanceOrderId);

            const captured = razorpay.pay(balanceOrderId);
            const eventId = randomUUID();
            const event = paymentEvent('payment.captured', captured);
            assert.equal((await webhook(event, eventId)).status, 200);
            assert.equal((await webhook(event, eventId)).status, 200);
            const order = (await request(paths(main.id).detail, { cookie: rider })).body.data.customOrder;
            assert.deepEqual([order.status, order.payments.advance.status, order.payments.balance.status], ['accepted', 'paid', 'paid']);
            assert.equal((await webhook(paymentEvent('payment.captured', captured))).status, 200);
            assert.equal((await CustomOrder.findById(main.id).lean()).payments.balance.razorpayPaymentId, captured.id);
        });

        await t.test('a webhook that beats the create response links the provider order', async () => {
            const { order } = await acceptedOrder();
            await CustomOrder.updateOne({ _id: order.id }, { $set: {
                'payments.advance.state': 'creating', 'payments.advance.creationStartedAt': new Date(), 'payments.advance.keyId': env.RAZORPAY_KEY_ID
            } });
            const remote = await razorpay.orders.create({ amount: order.payments.advance.amountPaise, currency: 'INR',
                receipt: `co_${order.id}_advance`, notes: { kind: 'custom_order', customOrderId: order.id, stage: 'advance' } });
            assert.equal((await webhook(paymentEvent('payment.captured', razorpay.pay(remote.id)))).status, 200);
            const stored = await CustomOrder.findById(order.id).lean();
            assert.deepEqual([stored.status, stored.payments.advance.state, stored.payments.advance.razorpayOrderId], ['accepted', 'paid', remote.id]);
        });

        await t.test('resume recovers a lost create response and resets an abandoned one', async () => {
            const { order: lost } = await acceptedOrder();
            await CustomOrder.updateOne({ _id: lost.id }, { $set: {
                'payments.advance.state': 'creating', 'payments.advance.creationStartedAt': new Date(), 'payments.advance.keyId': env.RAZORPAY_KEY_ID
            } });
            assert.equal((await resume(lost.id, 'advance')).status, 503, 'an in-flight create is never duplicated');
            const remote = await razorpay.orders.create({ amount: lost.payments.advance.amountPaise, currency: 'INR',
                receipt: `co_${lost.id}_advance`, notes: { kind: 'custom_order', customOrderId: lost.id, stage: 'advance' } });
            assert.equal((await resume(lost.id, 'advance')).body.data.razorpay.razorpayOrderId, remote.id);

            const { order: abandoned } = await acceptedOrder();
            await CustomOrder.updateOne({ _id: abandoned.id }, { $set: {
                'payments.advance.state': 'creating', 'payments.advance.creationStartedAt': new Date(Date.now() - 10 * 60000),
                'payments.advance.keyId': env.RAZORPAY_KEY_ID
            } });
            const fresh = await resume(abandoned.id, 'advance');
            assert.equal(fresh.status, 200);
            assert.match(fresh.body.data.razorpay.razorpayOrderId, /^order_/);
        });

        await t.test('a payment on a canceled order is flagged for reconciliation, not applied', async () => {
            const { order } = await acceptedOrder();
            const providerOrderId = (await resume(order.id, 'advance')).body.data.razorpay.razorpayOrderId;
            await CustomOrder.updateOne({ _id: order.id }, { $set: { status: 'canceled' } });
            const payment = razorpay.pay(providerOrderId);
            const late = await verify(order.id, 'advance', signed(providerOrderId, payment));
            assert.equal(late.status, 409);
            assert.equal(late.body.message, 'Payment requires reconciliation');
            assert.equal((await webhook(paymentEvent('payment.captured', payment))).status, 200);
            const stored = await CustomOrder.findById(order.id).lean();
            assert.deepEqual([stored.status, stored.payments.advance.state], ['canceled', 'awaiting_payment']);
            assert.ok(stored.reconciliationRequiredAt instanceof Date);
            assert.equal(code(await resume(order.id, 'advance')), 'order_canceled');
        });

        await t.test('state changes queued their emails', async () => {
            const events = await Notification.distinct('event');
            for (const event of ['quote.accepted', 'custom_order.advance_paid', 'custom_order.balance_paid', 'payment.reconciliation_needed']) assert.ok(events.includes(event), `${event} was queued`);
            const owners = await Notification.countDocuments({ 'recipient.kind': 'owner', event: { $in: ['custom_order.advance_paid', 'custom_order.balance_paid'] } });
            assert.ok(owners >= 2, 'the owner hears about payments received');
            assert.equal(JSON.stringify(await Notification.find().lean()).includes('@'), false, 'the outbox stores no addresses');
        });

        await t.test('logs carry no specs, addresses, payment references or secrets', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('custom_order.payment_applied') && output.includes('custom_order.created'));
            for (const secret of ['Forged gloss tank', 'Carbon Street', '9988776655', '560034', main.id, advanceOrderId, 'pay_fake',
                env.RAZORPAY_KEY_SECRET, env.RAZORPAY_WEBHOOK_SECRET, mongo.getUri()]) {
                assert.equal(output.includes(secret), false, 'log output leaked a sensitive value');
            }
        });
    } finally {
        setRazorpayClientForTests(null);
        console.log = consoleLog;
        console.error = consoleError;
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
    }
});
