import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { User } from '../src/models/user.model.js';
import { provisionOwner } from '../scripts/provision-owner.js';

const notFound = { success: false, message: 'Not found', errors: [] };

test('unknown /api routes return 404 before authentication; wrong methods return 405', async t => {
    const mongo = await MongoMemoryServer.create();
    const keys = ['STOREFRONT_ORIGINS', 'NODE_ENV', 'MANLY_DEBUG', 'MANLY_LOG_FORMAT', 'RAZORPAY_WEBHOOK_SECRET'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const logged = [];
    const consoleLog = console.log, consoleError = console.error;
    let server;
    try {
        Object.assign(process.env, { NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json', RAZORPAY_WEBHOOK_SECRET: 'fixture-webhook-secret' });
        console.log = (...args) => logged.push(args.join(' '));
        console.error = (...args) => logged.push(args.join(' '));
        await mongoose.connect(mongo.getUri(), { dbName: 'api_404_test' });
        const password = 'Not-found-fixture-2026';
        const owner = await User.create({ username: 'route-owner', fullname: 'Route Owner', email: 'route-owner@example.test', password });
        await User.create({ username: 'route-rider', fullname: 'Route Rider', email: 'route-rider@example.test', password });
        await provisionOwner(String(owner._id));

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;

        const request = async (path, { method = 'GET', cookie, csrf = false, headers = {}, body } = {}) => {
            const h = { ...headers };
            if (csrf) Object.assign(h, { Origin: origin, 'X-Requested-With': 'manly-storefront' });
            if (body !== undefined) h['Content-Type'] = 'application/json';
            if (cookie) h.Cookie = cookie;
            const response = await fetch(origin + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
            const text = await response.text();
            return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
        };
        const login = async loginField => {
            const response = await request('/api/users/login', { method: 'POST', csrf: true, body: { loginField, password } });
            assert.equal(response.status, 200);
            return response.headers.getSetCookie()[0].split(';')[0];
        };
        const ownerCookie = await login('route-owner');
        const rider = await login('route-rider');
        const expectNotFound = (response, label) => {
            assert.equal(response.status, 404, label);
            assert.deepEqual(response.body, notFound, label);
            assert.equal(response.headers.get('cache-control'), 'no-store', label);
            assert.match(response.headers.get('content-type'), /application\/json/, label);
        };

        await t.test('unknown paths are 404 for guests, without CSRF headers, and for every role', async () => {
            const requestId = randomUUID();
            const traced = await request('/api/secret-probe-path', { headers: { 'X-Request-Id': requestId } });
            expectNotFound(traced, 'guest GET');
            assert.equal(traced.headers.get('x-request-id'), requestId);
            for (const [path, method] of [
                ['/api/nope', 'POST'], ['/api/nope', 'DELETE'], ['/api/users/nope', 'PATCH'], ['/api/owner/nope', 'GET'],
                ['/api/owner/products/x/unknown', 'PATCH'], ['/api/users/me/orders/abc/extra', 'GET'], ['/api', 'GET'],
                ['/api/cart/a/b', 'PUT'], ['/api/webhooks/razorpay/extra', 'POST']
            ]) {
                expectNotFound(await request(path, { method }), `${method} ${path} guest`);
                expectNotFound(await request(path, { method, cookie: rider }), `${method} ${path} customer`);
                expectNotFound(await request(path, { method, cookie: ownerCookie, csrf: true }), `${method} ${path} owner`);
            }
        });

        await t.test('mixed-case paths and retired routes are 404 for every role', async () => {
            for (const [path, method] of [
                ['/api/Catalog/Products', 'GET'], ['/api/catalog/Products/', 'GET'], ['/API/catalog/products', 'GET'],
                ['/api/Store-Settings', 'GET'], ['/api/OWNER/orders', 'GET'], ['/api/users/ME', 'GET'], ['/api/Cart', 'GET'],
                ['/api/users/Login', 'POST'], ['/api/webhooks/Razorpay', 'POST'],
                ['/api/products/all', 'GET'], ['/api/products/test', 'GET'], ['/api/products/create', 'POST'],
                ['/api/categories/create', 'POST'], ['/api/categories/delete/0123456789abcdef01234567', 'DELETE']
            ]) {
                expectNotFound(await request(path, { method }), `${method} ${path} guest`);
                expectNotFound(await request(path, { method, cookie: ownerCookie, csrf: true }), `${method} ${path} owner`);
            }
            assert.equal((await request('/api/catalog/products/Bad_Slug')).status, 400, 'case in a parameter is data, not routing');
        });

        await t.test('the API docs are 404 while disabled', async () => {
            for (const path of ['/api/docs', '/api/docs/openapi.json', '/api/docs/init.js']) {
                expectNotFound(await request(path), path);
                expectNotFound(await request(path, { cookie: ownerCookie }), `${path} owner`);
            }
        });

        await t.test('known routes keep their authentication, role and CSRF answers', async () => {
            assert.equal((await request('/api/owner/orders')).status, 401);
            assert.equal((await request('/api/owner/orders', { cookie: rider })).status, 403);
            assert.equal((await request('/api/users/me')).status, 401);
            assert.equal((await request('/api/users/me/orders/abc')).status, 401);
            assert.equal((await request('/api/store-settings', { method: 'PATCH', body: { businessDisplayName: 'x' } })).status, 403);
            assert.equal((await request('/api/store-settings', { method: 'PATCH', csrf: true, body: { businessDisplayName: 'x' } })).status, 401);
            assert.equal((await request('/api/catalog/products')).status, 200);
            assert.equal((await request('/api/catalog/products/missing-part')).status, 404);
            assert.equal((await request('/api/cart')).status, 200);
            const head = await request('/api/catalog/products', { method: 'HEAD' });
            assert.equal(head.status, 200);
            const webhook = await request('/api/webhooks/razorpay', { method: 'POST', headers: { 'X-Razorpay-Signature': '0'.repeat(64) }, body: { event: 'payment.captured' } });
            assert.equal(webhook.status, 400);
            assert.equal(webhook.headers.get('cache-control'), 'no-store');
        });

        await t.test('a known path with another method is 405 with an Allow header', async () => {
            for (const [path, method, allow] of [
                ['/api/store-settings', 'DELETE', 'GET, HEAD, PATCH'],
                ['/api/catalog/products', 'PUT', 'GET, HEAD'],
                ['/api/webhooks/razorpay', 'GET', 'POST'],
                ['/api/owner/orders/abc', 'DELETE', 'GET, HEAD'],
                ['/api/users/login', 'GET', 'POST']
            ]) {
                for (const cookie of [undefined, ownerCookie]) {
                    const response = await request(path, { method, cookie });
                    assert.equal(response.status, 405, `${method} ${path}`);
                    assert.deepEqual(response.body, { success: false, message: 'Method not allowed', errors: [] });
                    assert.equal(response.headers.get('allow'), allow, `${method} ${path}`);
                    assert.equal(response.headers.get('cache-control'), 'no-store');
                }
            }
        });

        await t.test('paths outside /api are JSON 404s too', async () => {
            expectNotFound(await request('/nope'), '/nope');
            assert.equal((await request('/healthz')).status, 200);
        });

        await t.test('logs never record the requested path', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('security.gate_route_not_found'), 'debug events are emitted');
            assert.equal(output.includes('secret-probe-path'), false);
        });
    } finally {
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
