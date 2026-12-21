import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { parseConfig } from '../src/config.js';
import { createMailer, getProviders, paymentGateway } from '../src/container.js';
import { setRazorpayClientForTests } from '../src/services/payments/providers/razorpay.provider.js';

test('the mailer follows AUTH_MAIL_MODE and never runs locally in production', () => {
    assert.equal(createMailer(parseConfig({ AUTH_MAIL_MODE: 'local' })).localOnly, true);
    assert.equal(createMailer(parseConfig({ AUTH_MAIL_MODE: 'local', NODE_ENV: 'production' })), null);
    assert.equal(createMailer(parseConfig({})), null);
});

test('providers are the configured payment and shipping providers', () => {
    const { payments, shipping } = getProviders();
    assert.equal(payments.name, 'razorpay');
    assert.equal(shipping.name, 'static_pincode');
    assert.equal(typeof shipping.serviceability, 'function');
});

test('the payment gateway exposes provider calls, not the client or the key secret', async () => {
    const saved = { id: process.env.RAZORPAY_KEY_ID, secret: process.env.RAZORPAY_KEY_SECRET };
    const restore = (key, value) => (value === undefined ? delete process.env[key] : (process.env[key] = value));
    const client = { orders: { fetch: async id => ({ id }) }, payments: {} };
    try {
        process.env.RAZORPAY_KEY_ID = 'rzp_test_container';
        process.env.RAZORPAY_KEY_SECRET = 'container-secret';
        setRazorpayClientForTests(client);
        const gateway = await paymentGateway();
        assert.deepEqual(Object.keys(gateway).sort(),
            ['createOrder', 'fetchOrder', 'fetchOrderPayments', 'fetchPayment', 'keyId', 'listOrders', 'verifySignature']);
        assert.equal(gateway.keyId, 'rzp_test_container');
        assert.deepEqual(await gateway.fetchOrder('order_1'), { id: 'order_1' });
        const signature = createHmac('sha256', 'container-secret').update('order_1|pay_1').digest('hex');
        assert.equal(gateway.verifySignature('order_1|pay_1', signature), true);
        assert.equal(gateway.verifySignature('order_1|pay_2', signature), false);
        process.env.RAZORPAY_KEY_ID = 'rzp_live_container';
        await assert.rejects(paymentGateway(), { statusCode: 503 }, 'a live key is refused outside production');
    } finally {
        setRazorpayClientForTests(null);
        restore('RAZORPAY_KEY_ID', saved.id);
        restore('RAZORPAY_KEY_SECRET', saved.secret);
    }
});

test('going live is a key swap: production accepts live and test keys, other environments only test keys', async () => {
    const saved = Object.fromEntries(['NODE_ENV', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET'].map(key => [key, process.env[key]]));
    const restore = () => {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    };
    try {
        process.env.NODE_ENV = 'production';
        process.env.RAZORPAY_KEY_SECRET = 'live-secret-value';
        for (const keyId of ['rzp_live_abc123', 'rzp_test_abc123']) {
            process.env.RAZORPAY_KEY_ID = keyId;
            const gateway = await paymentGateway();
            assert.equal(gateway.keyId, keyId);
            const signature = createHmac('sha256', 'live-secret-value').update('order_1|pay_1').digest('hex');
            assert.equal(gateway.verifySignature('order_1|pay_1', signature), true);
        }
        for (const keyId of ['rzp_prod_abc', 'live_abc', '', undefined]) {
            if (keyId === undefined) delete process.env.RAZORPAY_KEY_ID;
            else process.env.RAZORPAY_KEY_ID = keyId;
            await assert.rejects(paymentGateway(), { statusCode: 503 }, String(keyId));
        }
        process.env.RAZORPAY_KEY_ID = 'rzp_live_abc123';
        process.env.NODE_ENV = 'test';
        await assert.rejects(paymentGateway(), { statusCode: 503 });
    } finally {
        restore();
    }
});
