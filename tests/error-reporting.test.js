import test from 'node:test';
import assert from 'node:assert/strict';
import { setErrorReporterForTests, errorReporter } from '../src/container.js';
import { buildEvent, createSentryReporter, parseDsn } from '../src/services/observability/providers/sentry.provider.js';
import { reportError } from '../src/services/observability/error-reporting.service.js';
import { parseConfig } from '../src/config.js';
import { withApi } from './helpers/harness.js';

const dsn = 'https://publickey@o123.ingest.example.io/4567';
const pii = new Error('duplicate key asha.rao@example.test phone 9876543210 pay_AbC123xyz9 at Flat 4B MG Road 560001');

test('DSN parsing accepts https DSNs only', () => {
    assert.deepEqual(parseDsn(dsn), { key: 'publickey', endpoint: 'https://o123.ingest.example.io/api/4567/envelope/' });
    assert.equal(parseDsn('http://k@host/1'), null);
    assert.equal(parseDsn('https://host/1'), null);
    assert.equal(parseDsn('nonsense'), null);
    assert.equal(createSentryReporter({ dsn: 'nonsense' }), null);
});

test('an event carries the error type, frames and request context, and no message or personal data', () => {
    const event = buildEvent(pii, { requestId: 'req-1', method: 'POST', route: '/api/users/me/orders/:orderId', status: 500 });
    const text = JSON.stringify(event);
    for (const secret of ['asha.rao', 'example.test', '9876543210', 'pay_AbC', 'Flat 4B', 'MG Road', '560001', 'duplicate key']) {
        assert.equal(text.includes(secret), false, `event leaked ${secret}`);
    }
    assert.equal(event.exception.values[0].type, 'Error');
    assert.equal(event.exception.values[0].value, 'redacted');
    assert.ok(event.exception.values[0].stacktrace.frames.length > 0);
    assert.deepEqual(event.tags, { requestId: 'req-1', method: 'POST', route: '/api/users/me/orders/:orderId', status: '500' });
    assert.equal('user' in event || 'request' in event, false);
});

test('the reporter posts a signed envelope, never throws, and caps its rate', async () => {
    const sent = [];
    const reporter = createSentryReporter({ dsn }, { fetchImpl: async (url, init) => { sent.push({ url, init }); return new Response('{}', { status: 200 }); } });
    await reporter.capture(pii, { requestId: 'r', route: '/x', status: 500 });
    assert.equal(sent[0].url, 'https://o123.ingest.example.io/api/4567/envelope/');
    assert.match(sent[0].init.headers['X-Sentry-Auth'], /sentry_key=publickey/);
    const [header, item, payload] = sent[0].init.body.split('\n').map(line => JSON.parse(line));
    assert.equal(item.type, 'event');
    assert.equal(header.event_id, payload.event_id);
    assert.equal(sent[0].init.body.includes('asha.rao'), false);

    const failing = createSentryReporter({ dsn }, { fetchImpl: async () => { throw new TypeError('offline'); } });
    await failing.capture(pii, {});
    const flood = [];
    const capped = createSentryReporter({ dsn }, { fetchImpl: async () => { flood.push(1); return new Response('{}'); } });
    for (let i = 0; i < 50; i++) await capped.capture(pii, {});
    assert.equal(flood.length, 30);
});

test('reporting is off without SENTRY_DSN and reportError never throws', () => {
    assert.equal(errorReporter(parseConfig({})), null);
    assert.equal(parseConfig({ SENTRY_DSN: '  ' }).sentryDsn, undefined);
    assert.doesNotThrow(() => reportError(pii, {}));
    setErrorReporterForTests({ capture() { throw new Error('boom'); } });
    try {
        assert.doesNotThrow(() => reportError(pii, {}));
    } finally {
        setErrorReporterForTests(undefined);
    }
});

test('a 5xx or an unhandled error is reported with its request id; a 4xx is not', async () => {
    await withApi('error_reporting_test', {}, async ({ request, customerCookie }) => {
        const captured = [];
        setErrorReporterForTests({ capture: (error, context) => captured.push({ kind: error.name, ...context }) });
        try {
            const notFound = await request('/api/users/me/orders/000000000000000000000000', { cookie: customerCookie });
            assert.equal(notFound.status, 404);
            assert.equal((await request('/api/users/me/orders')).status, 401);
            assert.equal(captured.length, 0, 'client errors are not reported');
            const { Order } = await import('../src/models/orders.model.js');
            const original = Order.find;
            Order.find = () => { throw new TypeError('unexpected for asha.rao@example.test'); };
            try {
                const failed = await request('/api/users/me/orders', { cookie: customerCookie });
                assert.equal(failed.status, 500);
                assert.deepEqual(failed.body, { success: false, message: 'Internal server error', errors: [] });
                assert.equal(captured.length, 1);
                assert.equal(captured[0].requestId, failed.headers.get('x-request-id'));
                assert.equal(captured[0].status, 500);
                assert.equal(captured[0].kind, 'TypeError');
                assert.equal(captured[0].route, '/api/users/me/orders');
                assert.equal(JSON.stringify(captured).includes('asha.rao'), false);
            } finally {
                Order.find = original;
            }
        } finally {
            setErrorReporterForTests(undefined);
        }
    });
});
