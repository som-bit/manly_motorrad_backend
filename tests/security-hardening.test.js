import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { newId, withApi } from './helpers/harness.js';

test('payment callbacks are rate limited per client', async t => {
    await withApi('security_rate_limits', {}, async ({ request, customerCookie }) => {
        const orderId = newId(), customOrderId = newId();
        const groups = {
            'checkout order payments': [
                [`/api/users/me/orders/${orderId}/verify`, { razorpayOrderId: 'order_x', razorpayPaymentId: 'pay_x', razorpaySignature: 'x' }],
                [`/api/users/me/orders/${orderId}/resume`],
                [`/api/users/me/orders/${orderId}/cancel`]
            ],
            'custom order payments': [
                [`/api/users/me/custom-orders/${customOrderId}/payments/advance/verify`, { razorpayOrderId: 'order_x', razorpayPaymentId: 'pay_x', razorpaySignature: 'x' }],
                [`/api/users/me/custom-orders/${customOrderId}/payments/advance/resume`]
            ]
        };
        for (const [name, endpoints] of Object.entries(groups)) {
            await t.test(`${name} share a limit of 30 a minute`, async () => {
                for (let attempt = 0; attempt < 30; attempt++) {
                    const [path, body] = endpoints[attempt % endpoints.length];
                    const response = await request(path, { method: 'POST', cookie: customerCookie, body });
                    assert.notEqual(response.status, 429, `${path} attempt ${attempt + 1}`);
                }
                const requestId = randomUUID();
                const [path, body] = endpoints[0];
                const limited = await request(path, { method: 'POST', cookie: customerCookie, body, headers: { 'X-Request-Id': requestId } });
                assert.equal(limited.status, 429);
                assert.deepEqual(limited.body, { success: false, message: 'Too many requests', errors: [] });
                assert.ok(Number(limited.headers.get('retry-after')) > 0);
                assert.equal(limited.headers.get('x-request-id'), requestId);
                assert.equal(limited.headers.get('cache-control'), 'no-store');
            });
        }
        await t.test('guests are refused before the limiter counts them', async () => {
            const response = await request(`/api/users/me/orders/${orderId}/resume`, { method: 'POST' });
            assert.equal(response.status, 401);
        });
    });
});

test('query strings and bodies never parse into objects', async t => {
    await withApi('security_parsers', {}, async ({ request, ownerCookie }) => {
        await t.test('bracket keys stay literal keys, not operators', async () => {
            const catalogue = await request('/api/catalog/products?model[$ne]=x');
            assert.equal(catalogue.status, 400);
            assert.equal(catalogue.body.errors[0].field, 'model[$ne]', 'the key is not parsed into { model: { $ne } }');
            const owner = await request('/api/owner/orders?status[$ne]=paid', { cookie: ownerCookie });
            assert.equal(owner.status, 200, 'an unknown literal key is ignored, never applied as a filter');
            assert.deepEqual(owner.body.data.orders, []);
        });
        await t.test('a repeated key is still rejected', async () => {
            const response = await request('/api/catalog/products?q=a&q=b');
            assert.equal(response.status, 400);
            assert.equal(response.body.errors[0].field, 'q');
        });
        await t.test('a form-encoded body is refused and not parsed', async () => {
            const response = await request('/api/users/login', {
                method: 'POST', body: 'loginField[$ne]=x&password[$ne]=x',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
            });
            assert.equal(response.status, 415);
        });
    });
});

test('responses carry a locked-down CSP, and HSTS in production', async () => {
    await withApi('security_headers', {}, async ({ request }) => {
        for (const path of ['/healthz', '/api/catalog/products', '/api/missing']) {
            const response = await request(path);
            assert.equal(response.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'", path);
            assert.equal(response.headers.get('strict-transport-security'), null, `${path} sends no HSTS outside production`);
            assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
        }
        const previous = process.env.NODE_ENV;
        try {
            process.env.NODE_ENV = 'production';
            const response = await request('/healthz');
            assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
        } finally {
            process.env.NODE_ENV = previous;
        }
    });
});
