import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { User } from '../src/models/user.model.js';
import { Session } from '../src/models/session.model.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { Product } from '../src/models/product.models.js';
import { Categories } from '../src/models/categories.model.js';
import { createLocalMailAdapter } from '../src/utils/recovery-mail.js';
import { hashSecret } from '../src/utils/auth-session.js';
import { provisionOwner } from '../scripts/provision-owner.js';

const close = server => server && new Promise(resolve => server.close(resolve));

test('customer/owner auth through a same-origin proxy and disposable MongoDB', async t => {
    const mongo = await MongoMemoryServer.create();
    const previous = Object.fromEntries(['STOREFRONT_ORIGINS', 'PASSWORD_RESET_URL', 'NODE_ENV'].map(key => [key, process.env[key]]));
    const previousMailer = app.locals.recoveryMailer;
    let api, proxy;
    try {
        process.env.NODE_ENV = 'test';
        await mongoose.connect(mongo.getUri(), { dbName: 'auth_m2_test' });
        await Promise.all([User.init(), Session.init(), AuthRateLimit.init()]);
        api = app.listen(0, '127.0.0.1');
        await once(api, 'listening');
        const upstream = `http://127.0.0.1:${api.address().port}`;
        // Exercise actual HTTP proxy forwarding: do not manufacture Origin or CSRF headers.
        proxy = http.createServer(async (req, res) => {
            try {
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                const headers = {};
                for (const name of ['cookie', 'origin', 'x-requested-with', 'content-type', 'authorization']) {
                    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
                }
                const response = await fetch(upstream + req.url, {
                    method: req.method, headers, redirect: 'manual',
                    body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks)
                });
                res.statusCode = response.status;
                for (const name of ['content-type', 'cache-control', 'retry-after']) {
                    if (response.headers.has(name)) res.setHeader(name, response.headers.get(name));
                }
                const cookies = response.headers.getSetCookie();
                if (cookies.length) res.setHeader('Set-Cookie', cookies);
                res.end(Buffer.from(await response.arrayBuffer()));
            } catch { res.writeHead(502).end(); }
        }).listen(0, '127.0.0.1');
        await once(proxy, 'listening');
        const storefront = `http://127.0.0.1:${proxy.address().port}`;
        process.env.STOREFRONT_ORIGINS = storefront;
        process.env.PASSWORD_RESET_URL = `${storefront}/reset-password`;
        app.locals.recoveryMailer = createLocalMailAdapter();

        const request = async (path, { method = 'GET', body, cookie, headers = {}, secure = true, direct = false, raw } = {}) => {
            const h = { ...(['GET', 'HEAD'].includes(method) || !secure ? {} : {
                Origin: storefront, 'X-Requested-With': 'manly-storefront'
            }), ...(body === undefined && raw === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers };
            if (cookie) h.Cookie = cookie;
            const response = await fetch((direct ? upstream : storefront) + path, {
                method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
            });
            const json = await response.json();
            assert.doesNotMatch(JSON.stringify(json), /"(?:password|refreashtoken|refreshToken|accessToken|resetTokenHash|resetTokenExpiresAt|authVersion)"\s*:|PRIVATE_REFRESH/);
            if (json.data?.user) assert.deepEqual(Object.keys(json.data.user).sort(),
                ['id', 'username', 'fullname', 'email', 'phone', 'address', 'avatar', 'role'].sort());
            return { status: response.status, body: json, headers: response.headers,
                cookie: response.headers.getSetCookie()[0]?.split(';')[0] };
        };
        const run = async (name, fn) => t.test(name, async () => {
            await AuthRateLimit.deleteMany({});
            await fn();
        });
        const input = { username: ' Rider ', fullname: 'Example Rider', email: ' Rider@Example.com ', password: ' safe password ' };
        let customerCookie, customerId, customerHash, ownerCookie, ownerId;
        const expectError = (response, status, message) => {
            assert.equal(response.status, status);
            assert.deepEqual(response.body, { success: false, message, errors: [] });
        };
        const login = (loginField = 'rider', password = input.password, cookie) => request('/api/users/login', {
            method: 'POST', body: { loginField, password }, cookie
        });

        await run('registration creates customer, sets host-only cookie, hashes session and excludes private fields', async () => {
            const result = await request('/api/users/register', { method: 'POST', body: input });
            assert.equal(result.status, 201);
            assert.equal(result.body.statusCode, 201);
            assert.equal(result.body.message, 'User created successfully');
            assert.equal(result.body.success, true);
            customerCookie = result.cookie;
            customerId = result.body.data.user.id;
            assert.deepEqual(result.body.data.user, { id: customerId, username: 'rider', fullname: 'Example Rider',
                email: 'rider@example.com', phone: null, address: null, avatar: null, role: 'customer' });
            const setCookie = result.headers.get('set-cookie');
            assert.match(setCookie, /HttpOnly/);
            assert.match(setCookie, /SameSite=Lax/);
            assert.match(setCookie, /Path=\//);
            assert.match(setCookie, /Max-Age=604800/);
            assert.doesNotMatch(setCookie, /Domain=|Secure/);
            assert.equal(result.headers.get('cache-control'), 'no-store');
            const stored = await User.findById(customerId).select('+password');
            customerHash = stored.password;
            assert.notEqual(customerHash, input.password);
            assert.ok(await bcrypt.compare(input.password, customerHash));
            assert.equal(stored.isAdmin, false);
            const secret = customerCookie.split('=')[1];
            const session = await Session.findOne({ user: customerId }).select('+tokenHash');
            assert.equal(session.tokenHash, hashSecret(secret));
            assert.notEqual(session.tokenHash, secret);
        });
        await run('duplicate normalized username/email and concurrent signup return 409 without hanging', async () => {
            expectError(await request('/api/users/register', { method: 'POST', body: input }), 409, 'Username or email already exists');
            expectError(await request('/api/users/register', { method: 'POST', body: { ...input, username: 'other' } }), 409, 'Username or email already exists');
            const data = { ...input, username: 'race', email: 'race@example.com' };
            const outcomes = await Promise.all([1, 2].map(() => request('/api/users/register', { method: 'POST', body: data })));
            assert.deepEqual(outcomes.map(r => r.status).sort(), [201, 409]);
        });
        await run('signup rejects privilege fields, malformed types and bcrypt-truncated passwords', async () => {
            for (const extra of [{ isAdmin: true }, { role: 'owner' }, { username: { $ne: null } }, { password: 'é'.repeat(37) }, { password: 'short' }]) {
                const r = await request('/api/users/register', { method: 'POST', body: { ...input, ...extra } });
                assert.equal(r.status, 400);
                assert.equal(r.body.message, 'Invalid request');
                assert.ok(r.body.errors.length);
            }
        });
        await run('username/email login, invalid credentials, session rotation and unchanged account hash', async () => {
            expectError(await login('rider', 'wrong-password'), 401, 'Invalid username or password');
            expectError(await login('missing', 'wrong-password'), 401, 'Invalid username or password');
            const result = await login(' RIDER@EXAMPLE.COM ', input.password, customerCookie);
            assert.equal(result.status, 200);
            assert.equal(result.body.data.user.id, customerId);
            expectError(await request('/api/users/me', { cookie: customerCookie }), 401, 'Authentication required');
            customerCookie = result.cookie;
            const me = await request('/api/users/me', { cookie: customerCookie });
            assert.equal(me.status, 200);
            assert.equal(me.body.data.user.role, 'customer');
            const account = await User.findById(customerId).select('+password');
            assert.equal(account.password, customerHash);
            await User.updateOne({ _id: customerId }, { $set: { refreashtoken: 'PRIVATE_REFRESH' } });
            assert.equal((await request('/api/users/me', { cookie: customerCookie })).status, 200);
        });
        await run('SSR-style direct current-user check, profile allowlist and unchanged password', async () => {
            assert.equal((await request('/api/users/me', { direct: true, cookie: customerCookie })).status, 200);
            const updated = await request('/api/users/me', { method: 'PATCH', cookie: customerCookie,
                body: { fullname: 'Updated Rider', phone: '1234', address: null } });
            assert.equal(updated.status, 200);
            assert.equal(updated.body.data.user.fullname, 'Updated Rider');
            for (const body of [{ isAdmin: true }, { email: 'x@example.com' }, { password: 'changed-password' }, {}]) {
                assert.equal((await request('/api/users/me', { method: 'PATCH', cookie: customerCookie, body })).status, 400);
            }
            assert.equal((await User.findById(customerId).select('+password')).password, customerHash);
        });
        await run('CSRF checks, content types, malformed JSON and exact 401/403 ordering', async () => {
            expectError(await request('/api/users/login', { method: 'POST', body: {}, secure: false }), 403, 'Request origin is not allowed');
            expectError(await request('/api/users/login', { method: 'POST', body: {}, headers: { Origin: 'https://evil.invalid' } }), 403, 'Request origin is not allowed');
            expectError(await request('/api/users/login', { method: 'POST', body: {}, headers: { 'X-Requested-With': '' } }), 403, 'Required request header is missing');
            expectError(await request('/api/users/login', { method: 'POST', raw: '{}', headers: { 'Content-Type': 'text/plain' } }), 415, 'Content-Type must be application/json');
            expectError(await request('/api/users/login', { method: 'POST', raw: '{bad' }), 400, 'Invalid JSON');
            assert.equal((await request('/api/users/logout', { method: 'POST', body: [] })).status, 400);
            expectError(await request('/api/users/logout', { method: 'POST', raw: 'text', headers: { 'Content-Type': 'text/plain' } }), 415, 'Content-Type must be application/json');
            expectError(await request('/api/users/login', { method: 'POST', raw: ' '.repeat(17000) }), 413, 'Request body is too large');
            const cors = await fetch(upstream + '/api/users/me', { headers: { Origin: 'https://evil.invalid' } });
            assert.equal(cors.headers.get('access-control-allow-origin'), null);
            await cors.json();
            expectError(await request('/api/users/me'), 401, 'Authentication required');
            expectError(await request('/api/users/me', { cookie: 'manly_session=malformed' }), 401, 'Authentication required');
            const bearer = jwt.sign({ _id: customerId, isAdmin: true }, 'legacy-test-secret');
            expectError(await request('/api/products/all', { headers: { Authorization: `Bearer ${bearer}` } }), 401, 'Authentication required');
        });
        await run('customers cannot access any owner route or mutate owner data', async () => {
            const category = await Categories.create({ name: 'Protected category' });
            const product = await Product.create({ name: 'Protected product', category: category._id, price: 0, stock: 0 });
            for (const [path, method] of [
                ['/api/products/all', 'GET'], ['/api/products/create', 'POST'],
                [`/api/products/delete/${product._id}`, 'DELETE'], ['/api/categories/create', 'POST'],
                [`/api/categories/delete/${category._id}`, 'DELETE']
            ]) {
                expectError(await request(path, { method }), 401, 'Authentication required');
                expectError(await request(path, { method, cookie: customerCookie }), 403, 'You do not have permission to perform this action');
            }
            assert.ok(await Product.findById(product._id));
            assert.ok(await Categories.findById(category._id));
        });
        await run('private owner provisioning preserves identity/hash, is idempotent and prevents a second owner', async () => {
            const owner = await User.create({ username: 'owner', fullname: 'Owner', email: 'owner@example.com', password: 'owner-password' });
            ownerId = String(owner._id);
            const before = (await User.findById(ownerId).select('+password')).password;
            assert.deepEqual(await provisionOwner(ownerId), { id: ownerId, role: 'owner' });
            assert.deepEqual(await provisionOwner(ownerId), { id: ownerId, role: 'owner' });
            assert.equal((await User.findById(ownerId).select('+password')).password, before);
            await assert.rejects(provisionOwner(customerId), /different owner/);
            await assert.rejects(User.updateOne({ _id: customerId }, { $set: { isAdmin: true } }), e => e.code === 11000);
            const result = await login('owner', 'owner-password');
            assert.equal(result.body.data.user.role, 'owner');
            ownerCookie = result.cookie;
            assert.equal((await request('/api/products/all', { cookie: ownerCookie })).status, 200);
            const stored = await User.findById(customerId).select('+password');
            assert.equal(stored.password, customerHash);
        });
        await run('owner CRUD sends correct envelopes and errors instead of hanging', async () => {
            const create = await request('/api/categories/create', { method: 'POST', cookie: ownerCookie, body: { name: 'Owner created' } });
            assert.equal(create.status, 201);
            assert.equal(create.body.statusCode, 201);
            assert.equal(create.body.message, 'Category created successfully');
            expectError(await request('/api/categories/create', { method: 'POST', cookie: ownerCookie, body: { name: 'Owner created' } }), 400, 'Category with this name already exists');
            expectError(await request('/api/products/create', { method: 'POST', cookie: ownerCookie, body: {} }), 400, 'Product name is required');
            expectError(await request('/api/products/delete/bad', { method: 'DELETE', cookie: ownerCookie }), 400, 'Invalid product ID');
            expectError(await request('/api/categories/delete/bad', { method: 'DELETE', cookie: ownerCookie }), 400, 'Invalid category ID');
            const removed = await request(`/api/categories/delete/${create.body.data._id}`, { method: 'DELETE', cookie: ownerCookie });
            assert.equal(removed.status, 200);
            assert.deepEqual(removed.body, { statusCode: 200, data: null, message: 'Category deleted successfully', success: true });
            expectError(await request(`/api/categories/delete/${create.body.data._id}`, { method: 'DELETE', cookie: ownerCookie }), 404, 'Category not found');
        });
        await run('current database role is enforced without trusting old cookie claims', async () => {
            await User.updateOne({ _id: ownerId }, { $set: { isAdmin: false } });
            expectError(await request('/api/products/all', { cookie: ownerCookie }), 403, 'You do not have permission to perform this action');
            assert.equal((await request('/api/users/me', { cookie: ownerCookie })).body.data.user.role, 'customer');
            await provisionOwner(ownerId);
        });
        await run('legacy missing role/version maps to customer and keeps existing hash/ID', async () => {
            const hash = await bcrypt.hash('legacy-password', 10);
            const { insertedId } = await User.collection.insertOne({ username: 'legacy', fullname: 'Legacy', email: 'legacy@example.com', password: hash, refreashtoken: 'PRIVATE_REFRESH' });
            const result = await login('legacy', 'legacy-password');
            assert.equal(result.status, 200);
            assert.equal(result.body.data.user.id, String(insertedId));
            assert.equal(result.body.data.user.role, 'customer');
            assert.equal((await request('/api/users/me', { cookie: result.cookie })).status, 200);
            assert.equal((await User.findById(insertedId).select('+password')).password, hash);
        });
        await run('logout revokes replayed cookies, clears browser cookie and is idempotent', async () => {
            const result = await request('/api/users/logout', { method: 'POST', cookie: customerCookie });
            assert.deepEqual(result.body, { statusCode: 200, data: null, message: 'Logout successful', success: true });
            assert.match(result.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
            expectError(await request('/api/users/me', { cookie: customerCookie }), 401, 'Authentication required');
            assert.equal((await request('/api/users/logout', { method: 'POST' })).status, 200);
            customerCookie = (await login()).cookie;
        });
        await run('recovery is generic, hashed, replaces tokens, consumes once and revokes every session', async () => {
            const secondCookie = (await login()).cookie;
            const known = await request('/api/users/forgot-password', { method: 'POST', body: { email: 'rider@example.com' } });
            const unknown = await request('/api/users/forgot-password', { method: 'POST', body: { email: 'missing@example.com' } });
            assert.equal(known.status, 202);
            assert.deepEqual(known.body, unknown.body);
            const mailer = app.locals.recoveryMailer;
            const delivered = () => mailer.messages.filter(m => m.deliver);
            const tokenFrom = message => new URLSearchParams(new URL(message.url).hash.slice(1)).get('token');
            const firstToken = tokenFrom(delivered().at(-1));
            const stored = await User.findById(customerId).select('+resetTokenHash');
            assert.equal(stored.resetTokenHash, hashSecret(firstToken));
            assert.notEqual(stored.resetTokenHash, firstToken);
            assert.equal(mailer.messages.at(-1).deliver, false);
            await request('/api/users/forgot-password', { method: 'POST', body: { email: 'rider@example.com' } });
            const token = tokenFrom(delivered().at(-1));
            expectError(await request('/api/users/reset-password', { method: 'POST', body: { token: firstToken, password: 'new-password' } }), 400, 'Invalid or expired reset token');
            const results = await Promise.all([1, 2].map(() => request('/api/users/reset-password', { method: 'POST', body: { token, password: 'new-password' } })));
            assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
            for (const cookie of [customerCookie, secondCookie]) expectError(await request('/api/users/me', { cookie }), 401, 'Authentication required');
            expectError(await login(), 401, 'Invalid username or password');
            const result = await login('rider', 'new-password');
            assert.equal(result.status, 200);
            const changed = await User.findById(customerId).select('+password +refreashtoken +resetTokenHash');
            assert.ok(await bcrypt.compare('new-password', changed.password));
            assert.equal(changed.refreashtoken, undefined);
            assert.equal(changed.resetTokenHash, undefined);
            customerCookie = result.cookie;
        });
        await run('expired reset token fails; recovery-disabled and queue-failed responses are generic', async () => {
            await request('/api/users/forgot-password', { method: 'POST', body: { email: 'rider@example.com' } });
            const message = app.locals.recoveryMailer.messages.filter(m => m.deliver).at(-1);
            const token = new URLSearchParams(new URL(message.url).hash.slice(1)).get('token');
            await User.updateOne({ _id: customerId }, { $set: { resetTokenExpiresAt: new Date(0) } });
            expectError(await request('/api/users/reset-password', { method: 'POST', body: { token, password: 'new-password' } }), 400, 'Invalid or expired reset token');
            const mailer = app.locals.recoveryMailer;
            for (const adapter of [undefined, { async sendPasswordReset() { throw new Error('private provider detail'); } }]) {
                app.locals.recoveryMailer = adapter;
                for (const email of ['rider@example.com', 'missing@example.com']) {
                    expectError(await request('/api/users/forgot-password', { method: 'POST', body: { email } }), 503, 'Password recovery is temporarily unavailable');
                }
            }
            app.locals.recoveryMailer = mailer;
        });
        await run('expiry/deleted accounts/password version invalidate sessions even before TTL cleanup', async () => {
            const secret = customerCookie.split('=')[1];
            await Session.updateOne({ tokenHash: hashSecret(secret) }, { $set: { expiresAt: new Date(0) } });
            expectError(await request('/api/users/me', { cookie: customerCookie }), 401, 'Authentication required');
            const cookie = (await login('legacy', 'legacy-password')).cookie;
            await User.deleteOne({ username: 'legacy' });
            expectError(await request('/api/users/me', { cookie }), 401, 'Authentication required');
            customerCookie = (await login('rider', 'new-password')).cookie;
            await User.updateOne({ _id: customerId }, { $inc: { authVersion: 1 } });
            expectError(await request('/api/users/me', { cookie: customerCookie }), 401, 'Authentication required');
        });
        await run('rate limiter returns 429 with Retry-After', async () => {
            for (let i = 0; i < 10; i++) expectError(await login('missing', 'wrong-password'), 401, 'Invalid username or password');
            const result = await login('missing', 'wrong-password');
            expectError(result, 429, 'Too many requests');
            assert.ok(Number(result.headers.get('retry-after')) > 0);
        });
        await run('production cookie is Secure; local mail cannot enable production recovery', async () => {
            process.env.NODE_ENV = 'production';
            try {
                const result = await login('owner', 'owner-password');
                assert.match(result.headers.get('set-cookie'), /; Secure/);
                assert.doesNotMatch(result.headers.get('set-cookie'), /Domain=/);
                process.env.PASSWORD_RESET_URL = 'https://storefront.example/reset-password';
                expectError(await request('/api/users/forgot-password', { method: 'POST', body: { email: 'owner@example.com' } }), 503, 'Password recovery is temporarily unavailable');
            } finally {
                process.env.NODE_ENV = 'test';
                process.env.PASSWORD_RESET_URL = `${storefront}/reset-password`;
            }
        });
        await run('multiple historical admins are reported before single-owner enforcement', async () => {
            await User.collection.dropIndex('sole_owner');
            await User.updateOne({ _id: customerId }, { $set: { isAdmin: true } });
            const before = await User.findById(customerId).select('+password');
            await assert.rejects(provisionOwner(ownerId), /Multiple existing admins/);
            assert.equal((await User.collection.indexes()).some(index => index.name === 'sole_owner'), false);
            assert.equal(await User.countDocuments({ isAdmin: true }), 2);
            assert.equal((await User.findById(customerId).select('+password')).password, before.password);
            await User.updateOne({ _id: customerId }, { $set: { isAdmin: false } });
            await provisionOwner(ownerId);
        });
    } finally {
        await close(proxy);
        await close(api);
        await mongoose.disconnect();
        await mongo.stop();
        app.locals.recoveryMailer = previousMailer;
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
});
