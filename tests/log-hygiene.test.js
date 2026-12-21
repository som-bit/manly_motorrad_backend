import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { Categories } from '../src/models/categories.model.js';
import { Product } from '../src/models/product.models.js';
import { app } from '../src/app.js';
import { config } from '../src/config.js';
import { createMailer } from '../src/container.js';
import { log } from '../src/utils/logger.js';
import { assertNoPersonalData, withApi } from './helpers/harness.js';

const hmac = (message, secret) => createHmac('sha256', secret).update(message).digest('hex');
const address = {
    recipientName: 'Asha Rao', phone: '9123456780', addressLine1: 'Flat 4B MG Road', locality: 'Indiranagar',
    cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560001'
};

test('the pattern checker rejects personal data and accepts ordinary lines', () => {
    for (const line of ['sent to a@b.test', 'phone 9876543210', 'pin 560001', '"pincode":"560001"', 'id pay_AbC123xyz9', 'id order_fake1']) {
        assert.throws(() => assertNoPersonalData([line]), undefined, line);
    }
    assert.throws(() => assertNoPersonalData(['at Flat 4B'], ['Flat 4B']));
    assertNoPersonalData(['{"event":"http.completed","status":200,"duration":12,"reason":"order_not_paid","requestId":"3f2b8c1e-aaaa-4bbb-8ccc-123456789abc"}']);
});

// Every step asserts its status, so a request rejected for a wrong field name
// cannot leave the scan checking nothing: sign-up, login, recovery, an address,
// a cart, a quote, a payment, its verification and a signed webhook all run.
test('sign-up, login, recovery, addresses and a full Razorpay payment log no personal data', async () => {
    const env = { LOG_LEVEL: 'debug', MANLY_DEBUG: '', CHECKOUT_SERVICEABLE_PINCODES: '560001', RAZORPAY_KEY_SECRET: 'fixture-key-secret-value', PASSWORD_RESET_URL: 'http://localhost:3000/reset-password' };
    await withApi('log_hygiene_test', { replSet: true, env }, async ({ request, customerCookie, razorpay, logged, origin }) => {
        const register = await request('/api/users/register', { method: 'POST', body: {
            username: 'asha-rider', fullname: 'Asha Rao', email: 'asha.rao@example.test', phone: '9123456780', password: 'Another-fixture-2026' } });
        assert.equal(register.status, 201);
        assert.equal((await request('/api/users/login', { method: 'POST', body: { loginField: 'asha.rao@example.test', password: 'wrong-password-value' } })).status, 401);
        // The harness app has no recovery mailer; give it the in-memory one so the recovery path really runs.
        app.locals.recoveryMailer = createMailer({ ...config(), mail: { ...config().mail, mode: 'local' } });
        try {
            assert.equal((await request('/api/users/forgot-password', { method: 'POST', body: { email: 'asha.rao@example.test' } })).status, 202);
        } finally {
            delete app.locals.recoveryMailer;
        }

        const category = await Categories.create({ name: 'Hygiene fixtures' });
        await Product.create({
            name: 'Hygiene panel', category: category._id, price: 1000, stock: 5, slug: 'hygiene-panel', publicationState: 'published',
            publicCatalog: { name: 'Hygiene panel', category: category._id, availability: 'in_stock', price: { amount: 1000, currency: 'INR' } }
        });
        const saved = await request('/api/users/me/addresses', { method: 'POST', cookie: customerCookie, body: address });
        assert.equal(saved.status, 201);
        const addressId = saved.body.data.addresses[0].id;
        assert.equal((await request('/api/users/me/cart/hygiene-panel', { method: 'PUT', cookie: customerCookie, body: { quantity: 1 } })).status, 200);
        const quote = await request('/api/users/me/checkout/quote', { method: 'POST', cookie: customerCookie, body: { addressId } });
        assert.equal(quote.body.data.status, 'quoted');
        const started = await request('/api/users/me/checkout/payment', { method: 'POST', cookie: customerCookie,
            body: { addressId, expectedTotalPaise: quote.body.data.totalPaise, attemptKey: randomUUID() } });
        assert.equal(started.status, 201);
        const { id: orderId } = started.body.data.order;
        const providerOrderId = started.body.data.razorpay.razorpayOrderId;
        assert.match(providerOrderId, /^order_/);

        const payment = razorpay.pay(providerOrderId, 'captured');
        const verified = await request(`/api/users/me/orders/${orderId}/verify`, { method: 'POST', cookie: customerCookie, body: {
            razorpayOrderId: providerOrderId, razorpayPaymentId: payment.id, razorpaySignature: hmac(`${providerOrderId}|${payment.id}`, env.RAZORPAY_KEY_SECRET) } });
        assert.equal(verified.status, 200);
        const event = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: payment.id, order_id: providerOrderId } } }, created_at: Date.now() });
        const webhook = await fetch(`${origin}/api/webhooks/razorpay`, { method: 'POST', body: event, headers: {
            'Content-Type': 'application/json', 'X-Razorpay-Event-Id': randomUUID(), 'X-Razorpay-Signature': hmac(event, 'fixture-webhook-secret-value') } });
        assert.equal(webhook.status, 200);

        assert.ok(logged.length > 10, 'the flow produced log lines to check');
        assert.ok(logged.some(line => line.includes('webhook.razorpay_applied')), 'the payment code ran and logged');
        assert.ok(logged.every(line => JSON.parse(line).timestamp), 'every line is single-line JSON with a timestamp');
        assertNoPersonalData(logged, ['Flat 4B', 'MG Road', 'Indiranagar', 'Asha', '560001', providerOrderId, payment.id, orderId, addressId]);
    });
});

test('log lines carry timestamp, level, event, requestId, route, status and duration; levels filter', async () => {
    await withApi('log_shape_test', { env: { LOG_LEVEL: 'info', MANLY_DEBUG: '' } }, async ({ request, logged }) => {
        log('debug', 'test.hidden');
        log('warn', 'test.shown');
        const response = await request('/api/catalog/products');
        const records = logged.map(line => JSON.parse(line));
        assert.equal(records.some(record => record.event === 'test.hidden'), false, 'debug is below LOG_LEVEL=info');
        assert.ok(records.some(record => record.event === 'test.shown'));
        // At the production default every request line is present, with all the B2 fields.
        const done = records.findLast(record => record.event === 'http.completed');
        assert.equal(done.level, 'info');
        assert.equal(done.requestId, response.headers.get('x-request-id'));
        assert.equal(done.route, '/api/catalog/products/');
        assert.equal(done.status, 200);
        assert.equal(typeof done.duration, 'number');
        assert.match(done.timestamp, /^\d{4}-\d\d-\d\dT/);
    });
    await withApi('log_level_warn_test', { env: { LOG_LEVEL: 'warn', MANLY_DEBUG: '' } }, async ({ request, logged }) => {
        await request('/api/catalog/products');
        assert.equal(logged.some(line => line.includes('http.completed')), false, 'request lines are info, below LOG_LEVEL=warn');
    });
});
