import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import { parseConfig } from '../src/config.js';
import { requestTimeout } from '../src/middlewares/request-timeout.js';
import { resetHealthCache } from '../src/services/health/health.service.js';
import { configureServerTimeouts, gracefulShutdown, handleShutdownSignals } from '../src/utils/server-lifecycle.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { withApi } from './helpers/harness.js';

test('/api/health reports the database and carries no internals', async t => {
    await withApi('health_test', {}, async ({ request, logged }) => {
        resetHealthCache();
        await t.test('200 with the database up', async () => {
            const requestId = randomUUID();
            const response = await request('/api/health', { headers: { 'X-Request-Id': requestId } });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('x-request-id'), requestId);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.deepEqual(Object.keys(response.body).sort(), ['database', 'status', 'uptimeSeconds']);
            assert.deepEqual([response.body.status, response.body.database], ['ok', 'up']);
            assert.equal((await request('/api/health?x=1')).status, 400);
            assert.equal((await request('/api/health', { method: 'POST' })).status, 405, 'reads only');
        });
        await t.test('503 with the database down, and nothing leaks', async () => {
            resetHealthCache();
            await mongoose.disconnect();
            const response = await request('/api/health');
            assert.equal(response.status, 503);
            assert.deepEqual([response.body.status, response.body.database], ['degraded', 'down']);
            assert.doesNotMatch(JSON.stringify(response.body) + logged.join('\n'), /mongodb:\/\/|127\.0\.0\.1:\d{5}/);
            resetHealthCache();
        });
    });
});

test('requestTimeout answers 503 for a stuck handler and leaves streaming responses alone', async () => {
    const app = express();
    app.use(requestTimeout(80));
    app.get('/stuck', () => {});
    app.get('/fast', (req, res) => res.json({ ok: true }));
    app.post('/upload', (req, res) => {
        req.resume();
        req.on('end', () => res.json({ received: true }));
    });
    app.get('/stream', (req, res) => {
        res.write('start\n');
        setTimeout(() => res.end('done\n'), 200);
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const base = `http://127.0.0.1:${server.address().port}`;
        const stuck = await fetch(base + '/stuck');
        assert.equal(stuck.status, 503);
        assert.equal(stuck.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await stuck.json(), { success: false, message: 'The request took too long. Try again.', errors: [] });
        assert.equal((await fetch(base + '/fast')).status, 200);
        assert.equal(await (await fetch(base + '/stream')).text(), 'start\ndone\n');

        // A multipart body that trickles in for longer than the timeout is not cut off.
        const upload = await new Promise((resolve, reject) => {
            const slow = http.request({ port: server.address().port, host: '127.0.0.1', method: 'POST', path: '/upload',
                headers: { 'Content-Type': 'multipart/form-data; boundary=x' } }, response => {
                let body = '';
                response.on('data', chunk => { body += chunk; });
                response.on('end', () => resolve({ status: response.statusCode, body }));
            });
            slow.on('error', reject);
            slow.write('--x\r\n');
            setTimeout(() => slow.end('--x--\r\n'), 250);
        });
        assert.deepEqual([upload.status, JSON.parse(upload.body)], [200, { received: true }]);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});

test('configureServerTimeouts outlasts the proxy keep-alive', () => {
    const server = http.createServer();
    configureServerTimeouts(server);
    assert.ok(server.keepAliveTimeout > 60_000, 'longer than the 60 s proxy keep-alive');
    assert.ok(server.headersTimeout > server.keepAliveTimeout);
    assert.ok(server.requestTimeout > 0);
});

test('gracefulShutdown drains in-flight requests, then stops workers in order, then exits 0', async () => {
    const order = [];
    let release;
    const server = http.createServer((req, res) => { release = () => res.end('finished'); order.push('request started'); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const agent = new http.Agent({ keepAlive: true });
    const inFlight = new Promise((resolve, reject) => {
        http.get({ port: server.address().port, host: '127.0.0.1', agent }, response => {
            let body = '';
            response.on('data', chunk => { body += chunk; });
            response.on('end', () => { order.push('request finished'); resolve(body); });
        }).on('error', reject);
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    const exited = new Promise(resolve => {
        gracefulShutdown({
            server, timeoutMs: 5000, exit: code => resolve(code),
            stops: [async () => { order.push('worker stopped'); }, async () => { order.push('database closed'); }]
        });
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(order, ['request started'], 'workers wait for the request to finish');
    release();
    assert.equal(await inFlight, 'finished');
    assert.equal(await exited, 0);
    assert.deepEqual(order, ['request started', 'request finished', 'worker stopped', 'database closed']);
    agent.destroy();
});

test('gracefulShutdown gives up after its timeout and reports a failing stop', async () => {
    const stuck = http.createServer(() => {});
    stuck.listen(0, '127.0.0.1');
    await once(stuck, 'listening');
    const request = http.get({ port: stuck.address().port, host: '127.0.0.1' }).on('error', () => {});
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(await new Promise(resolve => gracefulShutdown({ server: stuck, timeoutMs: 100, exit: resolve })), 1);
    request.destroy();
    stuck.closeAllConnections();

    const idle = http.createServer();
    idle.listen(0, '127.0.0.1');
    await once(idle, 'listening');
    const code = await new Promise(resolve => gracefulShutdown({ server: idle, exit: resolve, stops: [async () => { throw new Error('boom'); }] }));
    assert.equal(code, 1);
});

test('handleShutdownSignals starts one shutdown however many signals arrive', () => {
    const bus = new EventEmitter();
    let calls = 0;
    handleShutdownSignals(() => { calls += 1; }, ['SIGTERM', 'SIGINT'], bus);
    bus.emit('SIGTERM');
    bus.emit('SIGINT');
    bus.emit('SIGTERM');
    assert.equal(calls, 1);
});

test('the public catalogue CORS list comes from the environment, never a wildcard in production', async () => {
    const production = { NODE_ENV: 'production', STOREFRONT_ORIGINS: 'https://shop.example,https://www.shop.example' };
    assert.deepEqual(parseConfig(production).catalogueOrigins, ['https://shop.example', 'https://www.shop.example']);
    assert.deepEqual(parseConfig({ ...production, CORS_ORIGIN: 'https://a.example, https://b.example' }).catalogueOrigins,
        ['https://a.example', 'https://b.example']);
    assert.equal(parseConfig({}).catalogueOrigins, null, 'only an unconfigured development setup is open');

    await withApi('cors_test', { env: { CORS_ORIGIN: 'https://a.example,https://b.example' } }, async ({ request, origin }) => {
        const read = (from, path = '/api/catalog/products') => request(path, { headers: { Origin: from } });
        for (const allowed of ['https://a.example', 'https://b.example']) {
            assert.equal((await read(allowed)).headers.get('access-control-allow-origin'), allowed);
        }
        assert.equal((await read('https://evil.example')).headers.get('access-control-allow-origin'), null);
        assert.equal((await read(origin, '/api/users/me')).headers.get('access-control-allow-origin'), origin, 'storefront origin still allowed elsewhere');
        assert.equal((await read('https://a.example', '/api/users/me')).headers.get('access-control-allow-origin'), null,
            'a catalogue origin is not a storefront origin');
    });
});

test('customer writes share one per-client rate limit', async () => {
    await withApi('customer_write_limit_test', {}, async ({ request, customerCookie }) => {
        const write = () => request('/api/users/me/wishlist/no-such-product', { method: 'PUT', cookie: customerCookie });
        const first = await write();
        assert.notEqual(first.status, 429);
        await AuthRateLimit.updateMany({}, { $set: { count: 120 } });
        const limited = await write();
        assert.equal(limited.status, 429);
        assert.equal(limited.headers.get('cache-control'), 'no-store');
    });
});
