import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { Categories } from '../src/models/categories.model.js';
import { GuestCart } from '../src/models/guest-cart.model.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { hashSecret } from '../src/utils/auth-session.js';
import { provisionOwner } from '../scripts/provision-owner.js';

const cookieOf = (response, name) => response.headers.getSetCookie().find(header => header.startsWith(`${name}=`));
const valueOf = header => header?.split(';')[0];

test('guest cart is anonymous, CSRF-protected and merges into the account at sign-in', async t => {
    const mongo = await MongoMemoryServer.create();
    const keys = ['STOREFRONT_ORIGINS', 'NODE_ENV', 'MANLY_DEBUG', 'MANLY_LOG_FORMAT'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const logged = [];
    const consoleLog = console.log, consoleError = console.error;
    let server;
    try {
        Object.assign(process.env, { NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json' });
        console.log = (...args) => logged.push(args.join(' '));
        console.error = (...args) => logged.push(args.join(' '));
        await mongoose.connect(mongo.getUri(), { dbName: 'guest_cart_test' });
        await Promise.all([GuestCart.init(), AuthRateLimit.init()]);

        const password = 'Guest-cart-fixture-2026';
        const owner = await User.create({ username: 'cart-owner', fullname: 'Cart Owner', email: 'cart-owner@example.test', password });
        const rider = await User.create({ username: 'cart-rider', fullname: 'Cart Rider', email: 'cart-rider@example.test', password });
        await provisionOwner(String(owner._id));
        const category = await Categories.create({ name: 'Guest cart fixtures' });
        const product = (slug, stock, availability = 'in_stock') => Product.create({
            name: slug, category: category._id, price: 500, stock, slug, publicationState: 'published',
            publicCatalog: { name: slug, category: category._id, availability, price: { amount: 500, currency: 'INR' } }
        });
        await product('panel-a', 10);
        await product('panel-b', 3);
        await product('panel-c', 5);
        await product('sold-out', 0, 'out_of_stock');

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;

        const request = async (path, { method = 'GET', body, cookie, headers = {}, csrf = true, raw } = {}) => {
            const h = { ...headers };
            if (method !== 'GET' && csrf) Object.assign(h, { Origin: origin, 'X-Requested-With': 'manly-storefront' });
            if (body !== undefined) h['Content-Type'] = 'application/json';
            if (cookie) h.Cookie = cookie;
            const response = await fetch(origin + path, { method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
            return { status: response.status, headers: response.headers, body: await response.json(), response };
        };
        const put = (slug, quantity, cookie, options = {}) =>
            request(`/api/cart/${slug}`, { method: 'PUT', body: { quantity }, cookie, ...options });
        const lines = cart => cart.items.map(item => [item.product.slug, item.quantity, item.status]);
        let guestToken;

        await t.test('an empty guest cart needs no session and sets no cookie', async () => {
            const requestId = randomUUID();
            const empty = await request('/api/cart', { headers: { 'X-Request-Id': requestId } });
            assert.equal(empty.status, 200);
            assert.equal(empty.headers.get('cache-control'), 'no-store');
            assert.equal(empty.headers.get('x-request-id'), requestId);
            assert.deepEqual(empty.body.data, { items: [], subtotalPaise: 0, currency: 'INR' });
            assert.equal(empty.headers.getSetCookie().length, 0);
            const removed = await request('/api/cart/panel-a', { method: 'DELETE' });
            assert.equal(removed.status, 200);
            assert.equal(removed.headers.getSetCookie().length, 0);
        });

        await t.test('writes are CSRF-protected and validated', async () => {
            assert.equal((await put('panel-a', 1, null, { csrf: false })).status, 403);
            assert.equal((await request('/api/cart/panel-a', { method: 'DELETE', csrf: false })).status, 403);
            const text = await request('/api/cart/panel-a', { method: 'PUT', raw: 'quantity=1', headers: { 'Content-Type': 'text/plain' } });
            assert.equal(text.status, 415);
            assert.equal((await put('panel-a', 0)).status, 400);
            assert.equal((await put('panel-a', 100)).status, 400);
            assert.equal((await put('Bad_Slug', 1)).status, 400);
            assert.equal((await request('/api/cart/panel-a', { method: 'PUT', body: { quantity: 1, price: 1 } })).status, 400);
            const missing = await put('no-such-part', 1);
            assert.equal(missing.status, 404);
            assert.equal(missing.headers.getSetCookie().length, 0);
            const soldOut = await put('sold-out', 1);
            assert.equal(soldOut.status, 409);
            assert.equal(soldOut.body.errors[0].code, 'not_in_stock');
            assert.equal((await put('panel-b', 4)).body.errors[0].code, 'insufficient_stock');
            assert.equal(await GuestCart.countDocuments(), 0);
        });

        await t.test('the first write issues an httpOnly cookie and stores only its hash', async () => {
            const added = await put('panel-a', 2);
            assert.equal(added.status, 200);
            const header = cookieOf(added, 'manly_guest_cart');
            assert.match(header, /HttpOnly/i);
            assert.match(header, /Path=\/api(?:;|$)/);
            assert.match(header, /SameSite=Lax/i);
            guestToken = valueOf(header);
            const token = guestToken.split('=')[1];
            assert.match(token, /^[0-9a-f]{64}$/);
            const stored = await GuestCart.findOne().lean();
            assert.equal(stored.tokenHash, hashSecret(token));
            assert.equal(JSON.stringify(stored).includes(token), false);
            assert.deepEqual(lines(added.body.data), [['panel-a', 2, 'available']]);
            assert.equal(added.body.data.subtotalPaise, 100000);

            assert.equal((await put('panel-b', 3, guestToken)).status, 200);
            assert.equal((await put('panel-c', 2, guestToken)).status, 200);
            assert.equal((await request('/api/cart/panel-c', { method: 'DELETE', cookie: guestToken })).status, 200);
            assert.equal((await put('panel-c', 2, guestToken)).status, 200);
            const cart = await request('/api/cart', { cookie: guestToken });
            assert.deepEqual(lines(cart.body.data), [['panel-a', 2, 'available'], ['panel-b', 3, 'available'], ['panel-c', 2, 'available']]);
            assert.equal(cart.body.data.subtotalPaise, 350000);
            assert.equal(await GuestCart.countDocuments(), 1);
        });

        await t.test('a forged or malformed cookie reads as an empty cart and never reaches another cart', async () => {
            const forged = `manly_guest_cart=${randomBytes(32).toString('hex')}`;
            assert.deepEqual((await request('/api/cart', { cookie: forged })).body.data.items, []);
            assert.deepEqual((await request('/api/cart', { cookie: 'manly_guest_cart=../../etc' })).body.data.items, []);
            const fresh = await put('panel-a', 1, forged);
            assert.notEqual(valueOf(cookieOf(fresh, 'manly_guest_cart')), forged);
            assert.deepEqual(lines(fresh.body.data), [['panel-a', 1, 'available']]);
            assert.equal(await GuestCart.countDocuments(), 2);
        });

        await t.test('a guest cart holds at most 50 products', async () => {
            const token = randomBytes(32).toString('hex');
            await GuestCart.create({
                tokenHash: hashSecret(token), expiresAt: new Date(Date.now() + 60_000),
                items: Array.from({ length: 50 }, (_, index) => ({ slug: `filler-${index}`, quantity: 1 }))
            });
            const full = await put('panel-a', 1, `manly_guest_cart=${token}`);
            assert.equal(full.status, 409);
            assert.equal(full.body.errors[0].code, 'cart_full');
        });

        await t.test('customer sign-in merges the guest cart, caps quantities and drops unavailable lines', async () => {
            await User.updateOne({ _id: rider._id }, { $set: { cart: [{ slug: 'panel-a', quantity: 9 }], customerRevision: 4 } });
            await Product.updateOne({ slug: 'panel-c' }, { $set: { publicationState: 'unpublished' } });
            const login = await request('/api/users/login', { method: 'POST', body: { loginField: 'cart-rider', password }, cookie: guestToken });
            assert.equal(login.status, 200);
            assert.deepEqual(Object.keys(login.body.data), ['user']);
            const cleared = cookieOf(login, 'manly_guest_cart');
            assert.match(cleared, /^manly_guest_cart=;/);
            assert.match(cleared, /Expires=Thu, 01 Jan 1970/);
            assert.match(cleared, /Path=\/api/);
            assert.equal(await GuestCart.exists({ tokenHash: hashSecret(guestToken.split('=')[1]) }), null);

            const session = valueOf(cookieOf(login, 'manly_session'));
            const account = await request('/api/users/me/cart', { cookie: session });
            assert.deepEqual(lines(account.body.data), [['panel-a', 10, 'available'], ['panel-b', 3, 'available']]);
            const stored = await User.findById(rider._id).select('+customerRevision').lean();
            assert.equal(stored.customerRevision, 5);
        });

        await t.test('registration merges the guest cart into the new account', async () => {
            const added = await put('panel-b', 1);
            const cookie = valueOf(cookieOf(added, 'manly_guest_cart'));
            const registered = await request('/api/users/register', {
                method: 'POST', cookie,
                body: { username: 'new-rider', fullname: 'New Rider', email: 'new-rider@example.test', password }
            });
            assert.equal(registered.status, 201);
            assert.match(cookieOf(registered, 'manly_guest_cart'), /^manly_guest_cart=;/);
            const session = valueOf(cookieOf(registered, 'manly_session'));
            const account = await request('/api/users/me/cart', { cookie: session });
            assert.deepEqual(lines(account.body.data), [['panel-b', 1, 'available']]);
        });

        await t.test('owner sign-in leaves the guest cart untouched', async () => {
            const added = await put('panel-a', 1);
            const cookie = valueOf(cookieOf(added, 'manly_guest_cart'));
            const login = await request('/api/users/login', { method: 'POST', body: { loginField: 'cart-owner', password }, cookie });
            assert.equal(login.status, 200);
            assert.equal(cookieOf(login, 'manly_guest_cart'), undefined);
            assert.deepEqual(lines((await request('/api/cart', { cookie })).body.data), [['panel-a', 1, 'available']]);
        });

        await t.test('an empty or expired guest cart just clears the cookie at sign-in', async () => {
            const token = randomBytes(32).toString('hex');
            await GuestCart.collection.insertOne({
                tokenHash: hashSecret(token), items: [{ slug: 'panel-a', quantity: 1 }], revision: 0, expiresAt: new Date(Date.now() - 1000)
            });
            const login = await request('/api/users/login', {
                method: 'POST', body: { loginField: 'cart-rider', password }, cookie: `manly_guest_cart=${token}`
            });
            assert.equal(login.status, 200);
            assert.match(cookieOf(login, 'manly_guest_cart'), /^manly_guest_cart=;/);
            const session = valueOf(cookieOf(login, 'manly_session'));
            assert.deepEqual(lines((await request('/api/users/me/cart', { cookie: session })).body.data),
                [['panel-a', 10, 'available'], ['panel-b', 3, 'available']]);
        });

        await t.test('logs carry no tokens, slugs or personal data', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('guest_cart.merged'), 'debug events are emitted');
            for (const secret of [guestToken.split('=')[1], 'panel-a', 'cart-rider@example.test', 'Cart Rider', mongo.getUri()]) {
                assert.equal(output.includes(secret), false, 'log output leaked a sensitive value');
            }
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
