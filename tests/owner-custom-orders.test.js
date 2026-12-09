import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHmac, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { AuditLog } from '../src/models/audit-log.model.js';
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

test('owner custom orders: list, detail and production status with payment gates', async t => {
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
        await mongoose.connect(mongo.getUri(), { dbName: 'owner_custom_orders_test' });
        await Promise.all([AuthRateLimit.init(), Enquiry.init(), CustomOrder.init(), PaymentEvent.init()]);
        const razorpay = fakeRazorpay();
        setRazorpayClientForTests(razorpay);

        const password = 'Owner-custom-order-fixture-2026';
        const owner = await User.create({ username: 'oco-owner', fullname: 'Shop Owner', email: 'oco-owner@example.test', password });
        const riderUser = await User.create({ username: 'oco-rider', fullname: 'Custom Rider', email: 'oco-rider@example.test', password });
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
        const rider = await login('oco-rider');
        const ownerCookie = await login('oco-owner');
        const code = response => response.body.errors?.[0]?.code;

        const address = {
            recipientName: 'Custom Rider', phone: '9988776655', addressLine1: '12 Carbon Street', locality: 'Koramangala',
            cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560034'
        };
        const addressId = (await request('/api/users/me/addresses', { method: 'POST', cookie: rider, body: address })).body.data.addresses[0].id;
        const quoted = { specs: 'Forged gloss tank cover, 3K weave edges.', pricePaise: 2000000, leadTime: { minDays: 20, maxDays: 30 },
            validUntil: new Date(Date.now() + 7 * 86400000).toISOString() };
        const acceptedOrder = async (quote = quoted) => {
            const enquiry = await Enquiry.create({ user: riderUser._id, bike: { modelName: 'BMW S 1000 RR', modelKey: 'bmw-s-1000-rr', year: 2024 },
                part: 'Tank cover', finish: 'forged_gloss' });
            const sent = await request(`/api/owner/enquiries/${enquiry._id}/quotes`, { method: 'POST', cookie: ownerCookie, body: quote });
            const quoteId = sent.body.data.enquiry.quotes.at(-1).id;
            const accepted = await request(`/api/users/me/enquiries/${enquiry._id}/quotes/${quoteId}/accept`, { method: 'POST', cookie: rider, body: { addressId } });
            assert.equal(accepted.status, 200);
            return accepted.body.data.customOrder.id;
        };
        // Pays a stage end to end: resume, then a signed captured webhook.
        const pay = async (id, stage) => {
            const started = await request(`/api/users/me/custom-orders/${id}/payments/${stage}/resume`, { method: 'POST', cookie: rider });
            const payment = razorpay.pay(started.body.data.razorpay.razorpayOrderId);
            const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } }, created_at: Date.now() });
            const response = await fetch(origin + '/api/webhooks/razorpay', {
                method: 'POST', body: raw,
                headers: { 'Content-Type': 'application/json', 'X-Razorpay-Event-Id': randomUUID(), 'X-Razorpay-Signature': hmac(raw, env.RAZORPAY_WEBHOOK_SECRET) }
            });
            assert.equal(response.status, 200);
        };
        const list = (query = '', cookie = ownerCookie) => request(`/api/owner/custom-orders${query}`, { cookie });
        const detail = (id, cookie = ownerCookie) => request(`/api/owner/custom-orders/${id}`, { cookie });
        const setStatus = (id, body, options = {}) =>
            request(`/api/owner/custom-orders/${id}/status`, { method: 'PATCH', cookie: ownerCookie, body, ...options });
        const shipping = { status: 'shipped', carrier: 'Example Couriers', trackingNumber: 'EXTRACK778899' };

        const unpaid = await acceptedOrder();
        const advanced = await acceptedOrder();
        await pay(advanced, 'advance');
        const main = await acceptedOrder();
        await pay(main, 'advance');

        await t.test('only the owner reads and updates custom orders, with CSRF markers for writes', async () => {
            assert.equal((await list('', null)).status, 401);
            assert.equal((await list('', rider)).status, 403);
            assert.equal((await detail(main, null)).status, 401);
            assert.equal((await detail(main, rider)).status, 403);
            assert.equal((await setStatus(main, { status: 'in_production' }, { cookie: null })).status, 401);
            assert.equal((await setStatus(main, { status: 'in_production' }, { cookie: rider })).status, 403);
            assert.equal((await setStatus(main, { status: 'in_production' }, { csrf: false })).status, 403);
            assert.equal((await detail(main)).body.data.customOrder.status, 'accepted', 'rejected writes change nothing');
        });

        await t.test('the detail carries the customer contact, balance due and address', async () => {
            const response = await detail(main);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            const order = response.body.data.customOrder;
            assert.deepEqual(order.customer, { name: 'Custom Rider', email: 'oco-rider@example.test', phone: null });
            assert.deepEqual([order.status, order.balanceDuePaise, order.reconciliationRequired, order.shipment], ['accepted', 1000000, false, null]);
            assert.equal(order.deliveryAddress.line1, '12 Carbon Street');
            assert.equal((await detail('nope')).status, 400);
            assert.equal((await detail(String(new mongoose.Types.ObjectId()))).status, 404);
        });

        await t.test('the list filters by status and balance due and pages newest first', async () => {
            const all = await list();
            assert.equal(all.status, 200);
            assert.equal(all.headers.get('cache-control'), 'no-store');
            assert.deepEqual(all.body.data.customOrders.map(order => order.id), [main, advanced, unpaid]);
            assert.deepEqual(all.body.data.customOrders[0].customer, { name: 'Custom Rider' });
            assert.equal(all.body.data.customOrders[0].customer.email, undefined, 'the list carries no contact details');
            assert.deepEqual((await list('?status=awaiting_advance')).body.data.customOrders.map(order => order.id), [unpaid]);
            assert.equal((await list('?balanceDue=true')).body.data.customOrders.length, 3);
            assert.deepEqual((await list('?balanceDue=false')).body.data.customOrders, []);
            const first = await list('?limit=2');
            assert.equal(first.body.data.customOrders.length, 2);
            const next = await list(`?limit=2&cursor=${first.body.data.nextCursor}`);
            assert.deepEqual(next.body.data.customOrders.map(order => order.id), [unpaid]);
            assert.equal(next.body.data.nextCursor, null);
            for (const query of ['?status=paid', '?balanceDue=yes', '?limit=0', '?limit=101', '?cursor=***', '?sort=asc', '?status=accepted&status=shipped']) {
                assert.equal((await list(query)).status, 400, query);
            }
        });

        await t.test('status input is validated strictly', async () => {
            for (const body of [
                {}, { status: 'accepted' }, { status: 'awaiting_advance' }, { status: 'canceled' }, { status: 'packed' },
                { status: 'in_production', carrier: 'Example Couriers' }, { status: 'in_production', note: 'x' },
                { status: 'shipped' }, { status: 'shipped', carrier: 'Example Couriers' }, { ...shipping, carrier: ' ' },
                { ...shipping, trackingNumber: 'x'.repeat(101) }, { ...shipping, carrier: 'x'.repeat(81) }
            ]) {
                assert.equal((await setStatus(main, body)).status, 400, JSON.stringify(body));
            }
            assert.equal((await setStatus('nope', { status: 'in_production' })).status, 400);
            assert.equal((await setStatus(String(new mongoose.Types.ObjectId()), { status: 'in_production' })).status, 404);
        });

        await t.test('production needs the advance paid', async () => {
            const early = await setStatus(unpaid, { status: 'in_production' });
            assert.equal(early.status, 409);
            assert.equal(code(early), 'advance_unpaid');
        });

        await t.test('status moves one step at a time and shipping needs the balance paid', async () => {
            const skipped = await setStatus(main, { status: 'quality_check' });
            assert.equal(skipped.status, 409);
            assert.equal(code(skipped), 'invalid_status_transition');

            const requestId = randomUUID();
            const started = await setStatus(main, { status: 'in_production' }, { headers: { 'X-Request-Id': requestId } });
            assert.equal(started.status, 200);
            assert.equal(started.headers.get('x-request-id'), requestId);
            assert.equal(started.headers.get('cache-control'), 'no-store');
            assert.equal(started.body.data.customOrder.status, 'in_production');
            const repeated = await setStatus(main, { status: 'in_production' });
            assert.equal(repeated.status, 200, 'repeating the current status is a no-op');
            assert.equal(repeated.body.data.customOrder.updatedAt, started.body.data.customOrder.updatedAt);

            assert.equal((await setStatus(main, { status: 'quality_check' })).status, 200);
            assert.equal((await setStatus(main, { status: 'ready_for_dispatch' })).status, 200);
            const backwards = await setStatus(main, { status: 'in_production' });
            assert.equal(backwards.status, 409);
            assert.equal(code(backwards), 'invalid_status_transition');

            const unpaidBalance = await setStatus(main, shipping);
            assert.equal(unpaidBalance.status, 409);
            assert.equal(code(unpaidBalance), 'balance_unpaid');
            await pay(main, 'balance');
            const shipped = await setStatus(main, shipping);
            assert.equal(shipped.status, 200);
            const order = shipped.body.data.customOrder;
            assert.deepEqual([order.status, order.balanceDuePaise], ['shipped', 0]);
            assert.deepEqual({ ...order.shipment, shippedAt: undefined },
                { carrier: 'Example Couriers', trackingNumber: 'EXTRACK778899', shippedAt: undefined, deliveredAt: null });
            assert.equal((await setStatus(main, shipping)).status, 200, 'the same shipment again is a no-op');
            const retracked = await setStatus(main, { ...shipping, trackingNumber: 'OTHER1' });
            assert.equal(retracked.status, 409);
            assert.equal(code(retracked), 'invalid_status_transition');

            const delivered = await setStatus(main, { status: 'delivered' });
            assert.equal(delivered.status, 200);
            assert.ok(delivered.body.data.customOrder.shipment.deliveredAt);
            assert.equal(code(await setStatus(main, { status: 'shipped', carrier: 'A', trackingNumber: 'B' })), 'invalid_status_transition');

            const customerView = (await request(`/api/users/me/custom-orders/${main}`, { cookie: rider })).body.data.customOrder;
            assert.equal(customerView.status, 'delivered');
            assert.deepEqual(customerView.shipment, delivered.body.data.customOrder.shipment);
            assert.equal(customerView.customer, undefined, 'the customer view has no owner fields');
        });

        await t.test('a fully advanced order ships with no balance; filters follow the balance', async () => {
            const paidInFull = await acceptedOrder({ ...quoted, pricePaise: 500000, advancePaise: 500000 });
            await pay(paidInFull, 'advance');
            for (const status of ['in_production', 'quality_check', 'ready_for_dispatch']) {
                assert.equal((await setStatus(paidInFull, { status })).status, 200, status);
            }
            assert.equal((await setStatus(paidInFull, shipping)).status, 200);
            assert.deepEqual((await list('?balanceDue=false')).body.data.customOrders.map(order => order.id), [paidInFull, main]);
            assert.deepEqual((await list('?balanceDue=true&status=accepted')).body.data.customOrders.map(order => order.id), [advanced]);
        });

        await t.test('a canceled order cannot move', async () => {
            await CustomOrder.updateOne({ _id: advanced }, { $set: { status: 'canceled' } });
            const response = await setStatus(advanced, { status: 'in_production' });
            assert.equal(response.status, 409);
            assert.equal(code(response), 'order_canceled');
            assert.deepEqual((await list('?balanceDue=true')).body.data.customOrders.map(order => order.id), [unpaid]);
            assert.ok((await list('?balanceDue=false')).body.data.customOrders.some(order => order.id === advanced));
        });

        await t.test('the timeline records every status, oldest first, for owner and customer', async () => {
            const owner = (await detail(main)).body.data.customOrder;
            assert.deepEqual(owner.timeline.map(entry => entry.status),
                ['awaiting_advance', 'accepted', 'in_production', 'quality_check', 'ready_for_dispatch', 'shipped', 'delivered']);
            assert.ok(owner.timeline.every(entry => !Number.isNaN(Date.parse(entry.at))));
            const customer = (await request(`/api/users/me/custom-orders/${main}`, { cookie: rider })).body.data.customOrder;
            assert.deepEqual(customer.timeline, owner.timeline);
        });

        await t.test('the list searches part and bike model', async () => {
            assert.equal((await list('?q=tank')).body.data.customOrders.length, 4);
            assert.deepEqual((await list('?q=no-such-part')).body.data.customOrders, []);
            assert.equal((await list('?q=.*')).body.data.customOrders.length, 0, 'the term is literal, not a pattern');
            assert.equal((await list(`?q=${'x'.repeat(101)}`)).status, 400);
        });

        const addNote = (id, body, options = {}) =>
            request(`/api/owner/custom-orders/${id}/notes`, { method: 'POST', cookie: ownerCookie, body, ...options });
        await t.test('owner notes are validated, guarded and private to the owner', async () => {
            assert.equal((await addNote(main, { text: 'x' }, { cookie: null })).status, 401);
            assert.equal((await addNote(main, { text: 'x' }, { cookie: rider })).status, 403);
            assert.equal((await addNote(main, { text: 'x' }, { csrf: false })).status, 403);
            for (const body of [{}, { text: ' ' }, { text: 'x'.repeat(2001) }, { text: 'ok', pinned: true }, { text: 7 }]) {
                assert.equal((await addNote(main, body)).status, 400, JSON.stringify(body));
            }
            assert.equal((await addNote('nope', { text: 'x' })).status, 400);
            assert.equal((await addNote(String(new mongoose.Types.ObjectId()), { text: 'x' })).status, 404);
            const requestId = randomUUID();
            const added = await addNote(main, { text: '  Customer prefers evening calls  ' }, { headers: { 'X-Request-Id': requestId } });
            assert.equal(added.status, 200);
            assert.equal(added.headers.get('x-request-id'), requestId);
            assert.deepEqual(added.body.data.customOrder.notes.map(note => note.text), ['Customer prefers evening calls']);
            const customer = (await request(`/api/users/me/custom-orders/${main}`, { cookie: rider })).body.data.customOrder;
            assert.equal(customer.notes, undefined, 'customers never see owner notes');
        });

        const cancel = (id, body, options = {}) =>
            request(`/api/owner/custom-orders/${id}/cancel`, { method: 'POST', cookie: ownerCookie, body, ...options });
        await t.test('the owner cancels unshipped orders and records what must be refunded', async () => {
            assert.equal((await cancel(unpaid, { reason: 'x' }, { cookie: null })).status, 401);
            assert.equal((await cancel(unpaid, { reason: 'x' }, { cookie: rider })).status, 403);
            assert.equal((await cancel(unpaid, { reason: 'x' }, { csrf: false })).status, 403);
            for (const body of [{}, { reason: '' }, { reason: 'x'.repeat(501) }, { reason: 'ok', refund: true }]) {
                assert.equal((await cancel(unpaid, body)).status, 400, JSON.stringify(body));
            }
            assert.equal((await cancel(String(new mongoose.Types.ObjectId()), { reason: 'x' })).status, 404);

            const delivered = await cancel(main, { reason: 'Too late' });
            assert.equal(delivered.status, 409);
            assert.equal(code(delivered), 'order_not_cancelable');

            const unpaidCanceled = await cancel(unpaid, { reason: 'Customer stopped responding' });
            assert.equal(unpaidCanceled.status, 200);
            const unpaidOrder = unpaidCanceled.body.data.customOrder;
            assert.equal(unpaidOrder.status, 'canceled');
            assert.deepEqual({ ...unpaidOrder.cancellation, canceledAt: undefined },
                { reason: 'Customer stopped responding', canceledBy: 'owner', canceledAt: undefined, refundDuePaise: 0 });
            assert.equal(unpaidOrder.timeline.at(-1).status, 'canceled');
            assert.equal((await cancel(unpaid, { reason: 'Again' })).status, 200, 'canceling again is a no-op');

            const paidAdvance = await acceptedOrder();
            await pay(paidAdvance, 'advance');
            assert.equal((await setStatus(paidAdvance, { status: 'in_production' })).status, 200);
            const paidCanceled = (await cancel(paidAdvance, { reason: 'Material unavailable' })).body.data.customOrder;
            assert.equal(paidCanceled.cancellation.refundDuePaise, 1000000);
            const customer = (await request(`/api/users/me/custom-orders/${paidAdvance}`, { cookie: rider })).body.data.customOrder;
            assert.equal(customer.cancellation.reason, 'Material unavailable');
            const resumed = await request(`/api/users/me/custom-orders/${paidAdvance}/payments/balance/resume`, { method: 'POST', cookie: rider });
            assert.equal(code(resumed), 'order_canceled', 'a canceled order takes no further payment');

            const audit = await AuditLog.find({ targetId: paidAdvance }).lean();
            assert.deepEqual(audit.map(entry => entry.action).sort(),
                ['custom_order.canceled', 'custom_order.status_updated']);
            assert.equal(String(audit[0].actor), String(owner._id));
        });

        await t.test('a stage mid-payment blocks cancellation', async () => {
            const pending = await acceptedOrder();
            await CustomOrder.updateOne({ _id: pending }, { $set: { 'payments.advance.state': 'processing' } });
            const response = await cancel(pending, { reason: 'x' });
            assert.equal(response.status, 409);
            assert.equal(code(response), 'payment_in_progress');
        });

        await t.test('state changes queued their emails', async () => {
            const events = await Notification.distinct('event');
            for (const event of ['custom_order.in_production', 'custom_order.quality_check', 'custom_order.ready_for_dispatch', 'custom_order.shipped', 'custom_order.delivered', 'custom_order.canceled']) assert.ok(events.includes(event), `${event} was queued`);
            const shipped = await Notification.findOne({ event: 'custom_order.shipped' }).lean();
            assert.deepEqual(Object.keys(shipped.data).sort(), ['carrier', 'linkId', 'orderRef', 'trackingNumber']);
            assert.equal(JSON.stringify(await Notification.find().lean()).includes('@'), false, 'the outbox stores no addresses');
        });

        await t.test('logs carry no tracking, carriers, contacts or identifiers', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('owner.custom_order_status_updated'));
            for (const secret of ['EXTRACK778899', 'Example Couriers', 'oco-rider@example.test', 'Custom Rider', 'evening calls', 'Material unavailable', main, advanced, unpaid]) {
                assert.equal(output.includes(secret), false, 'logs leaked a protected value');
            }
        });
    } finally {
        console.log = consoleLog;
        console.error = consoleError;
        setRazorpayClientForTests(null);
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
});
