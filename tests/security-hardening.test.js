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
