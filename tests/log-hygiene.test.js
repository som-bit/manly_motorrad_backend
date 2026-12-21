import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi } from './helpers/harness.js';
import { log } from '../src/utils/logger.js';

// Personal data never reaches a log line: emails, phone numbers, PIN codes,
// street addresses and Razorpay ids are all rejected by pattern, so a new log
// call that carries one fails here whatever field it uses.
const forbidden = [
    ['an email address', /[\w.+-]+@[\w-]+\.[\w.-]+/],
    ['a phone number', /(?<![\w.-])(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/],
    ['a PIN code', /(?<![\w.-])\d{6}(?![\w.-])/],
    ['a Razorpay id', /\b(?:pay|order|rfnd|refund|plink)_[A-Za-z0-9]{6,}/],
    ['a street address', /MG Road|Flat 4B/i]
];

function assertNoPersonalData(lines) {
    for (const line of lines) {
        for (const [what, pattern] of forbidden) assert.doesNotMatch(line, pattern, `a log line carries ${what}`);
    }
}

const address = {
    fullName: 'Asha Rao', phone: '9876543210', line1: 'Flat 4B, MG Road', city: 'Bengaluru', state: 'Karnataka', pincode: '560001'
};

test('requests across sign-up, login, recovery, addresses and checkout log no personal data', async () => {
    await withApi('log_hygiene_test', { replSet: true, env: { LOG_LEVEL: 'debug', MANLY_DEBUG: '' } }, async ({ request, customerCookie, logged }) => {
        await request('/api/users/register', { method: 'POST', body: {
            username: 'asha-rider', fullname: 'Asha Rao', email: 'asha.rao@example.test', phone: '9876543210', password: 'Another-fixture-2026'
        } });
        await request('/api/users/login', { method: 'POST', body: { loginField: 'asha.rao@example.test', password: 'wrong-password-value' } });
        await request('/api/users/forgot-password', { method: 'POST', body: { email: 'asha.rao@example.test' } });
        await request('/api/users/me/addresses', { method: 'POST', cookie: customerCookie, body: address });
        await request('/api/users/me/checkout/quote', { method: 'POST', cookie: customerCookie, body: { pincode: '560001', items: [] } });
        await request('/api/users/me/orders', { cookie: customerCookie });
        await request('/api/catalog/products');
        assert.ok(logged.length > 5, 'the flow produced log lines to check');
        assert.ok(logged.every(line => JSON.parse(line).timestamp), 'every line is single-line JSON with a timestamp');
        assertNoPersonalData(logged);
    });
});

test('the checker itself rejects personal data', () => {
    for (const line of ['sent to a@b.test', 'phone 9876543210', 'pin 560001', 'id pay_AbC123xyz9', 'at Flat 4B']) {
        assert.throws(() => assertNoPersonalData([line]));
    }
    assertNoPersonalData(['{"event":"http.completed","status":200,"duration":12,"requestId":"3f2b8c1e-aaaa-4bbb-8ccc-123456789abc"}']);
});

test('log lines carry timestamp, level, event, requestId, route, status and duration; levels filter', async () => {
    await withApi('log_shape_test', { env: { LOG_LEVEL: 'info', MANLY_DEBUG: '' } }, async ({ request, logged }) => {
        log('debug', 'test.hidden');
        log('warn', 'test.shown');
        const response = await request('/api/catalog/products');
        const records = logged.map(line => JSON.parse(line));
        assert.equal(records.some(record => record.event === 'test.hidden'), false, 'debug is below LOG_LEVEL=info');
        assert.ok(records.some(record => record.event === 'test.shown'));
        // At info the per-request line is debug-level, so a 5xx is what carries route and status.
        assert.equal(response.status, 200);
    });
    await withApi('log_shape_debug_test', { env: { LOG_LEVEL: 'debug', MANLY_DEBUG: '' } }, async ({ request, logged }) => {
        const response = await request('/api/catalog/products');
        const done = logged.map(line => JSON.parse(line)).findLast(record => record.event === 'http.completed');
        assert.equal(done.requestId, response.headers.get('x-request-id'));
        assert.deepEqual(Object.keys(done).filter(key => ['timestamp', 'level', 'event', 'requestId', 'route', 'status', 'duration'].includes(key)).sort(),
            ['duration', 'event', 'level', 'requestId', 'route', 'status', 'timestamp']);
        assert.equal(done.route, '/api/catalog/products/');
        assert.equal(typeof done.duration, 'number');
    });
});
