import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../../src/app.js';
import { User } from '../../src/models/user.model.js';
import { setRazorpayClientForTests } from '../../src/services/payments/providers/razorpay.provider.js';
import { provisionOwner } from '../../scripts/provision-owner.js';
import { fakeRazorpay } from './razorpay-fake.js';

export const password = 'Harness-fixture-password-2026';
export const testEnv = {
    NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json',
    RAZORPAY_KEY_ID: 'rzp_test_fixture', RAZORPAY_KEY_SECRET: 'fixture-key-secret-value',
    RAZORPAY_WEBHOOK_SECRET: 'fixture-webhook-secret-value',
    CHECKOUT_SERVICEABLE_PINCODES: 'ALL_INDIA', CHECKOUT_FLAT_SHIPPING_PAISE: '5000',
    CHECKOUT_PRICE_MODE: 'final_inr', CHECKOUT_RESERVATION_MINUTES: '30'
};

// Runs body(ctx) against a disposable database and a live HTTP server, with an
// owner and a customer signed up, logs captured and env restored afterwards.
// ctx: { request, login, origin, owner, customer, ownerCookie, customerCookie, logged, razorpay }
export async function withApi(name, { replSet = false, env = {} } = {}, body) {
    const mongo = replSet
        ? await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
        : await MongoMemoryServer.create();
    const settings = { ...testEnv, ...env };
    const keys = [...Object.keys(settings), 'STOREFRONT_ORIGINS'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const logged = [];
    const consoleLog = console.log, consoleError = console.error;
    let server;
    try {
        Object.assign(process.env, settings);
        console.log = (...args) => logged.push(args.join(' '));
        console.error = (...args) => logged.push(args.join(' '));
        await mongoose.connect(mongo.getUri(), { dbName: name });
        await Promise.all(Object.values(mongoose.models).map(model => model.init()));
        const razorpay = fakeRazorpay();
        setRazorpayClientForTests(razorpay);

        const owner = await User.create({ username: `${name}-owner`, fullname: 'Shop Owner', email: `${name}-owner@example.test`, password });
        const customer = await User.create({ username: `${name}-rider`, fullname: 'Test Rider', email: `${name}-rider@example.test`, password });
        await provisionOwner(String(owner._id));

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;

        // body: JSON value, FormData, or undefined. raw: return the Response.
        const request = async (path, { method = 'GET', body, cookie, csrf = true, headers = {}, raw = false } = {}) => {
            const h = { ...headers };
            if (!['GET', 'HEAD'].includes(method) && csrf) Object.assign(h, { Origin: origin, 'X-Requested-With': 'manly-storefront' });
            let payload = body;
            if (body !== undefined && !(body instanceof FormData) && typeof body !== 'string') {
                h['Content-Type'] = 'application/json';
                payload = JSON.stringify(body);
            }
            if (cookie) h.Cookie = cookie;
            const response = await fetch(origin + path, { method, headers: h, body: payload });
            if (raw) return response;
            const text = await response.text();
            let json = null;
            try { json = text ? JSON.parse(text) : null; } catch { json = text; }
            return { status: response.status, headers: response.headers, body: json };
        };
        const login = async loginField => {
            const response = await request('/api/users/login', { method: 'POST', body: { loginField, password } });
            assert.equal(response.status, 200, `login ${loginField}`);
            return response.headers.getSetCookie().find(cookie => cookie.startsWith('manly_session=')).split(';')[0];
        };
        const ownerCookie = await login(`${name}-owner`);
        const customerCookie = await login(`${name}-rider`);
        await body({ request, login, origin, owner, customer, ownerCookie, customerCookie, logged, razorpay });
    } finally {
        console.log = consoleLog;
        console.error = consoleError;
        setRazorpayClientForTests(null);
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

export const code = response => response.body?.errors?.[0]?.code;
export const newId = () => String(new mongoose.Types.ObjectId());

// Standard guard checks for an owner endpoint: guest 401, customer 403, missing CSRF 403.
export async function assertOwnerGuards({ request, customerCookie, ownerCookie }, path, { method = 'GET', body } = {}) {
    assert.equal((await request(path, { method, body })).status, 401, `${method} ${path} guest`);
    assert.equal((await request(path, { method, body, cookie: customerCookie })).status, 403, `${method} ${path} customer`);
    if (!['GET', 'HEAD'].includes(method)) {
        assert.equal((await request(path, { method, body, cookie: ownerCookie, csrf: false })).status, 403, `${method} ${path} csrf`);
    }
}

export async function assertCustomerGuards({ request, ownerCookie, customerCookie }, path, { method = 'GET', body } = {}) {
    assert.equal((await request(path, { method, body })).status, 401, `${method} ${path} guest`);
    assert.equal((await request(path, { method, body, cookie: ownerCookie })).status, 403, `${method} ${path} owner`);
    if (!['GET', 'HEAD'].includes(method)) {
        assert.equal((await request(path, { method, body, cookie: customerCookie, csrf: false })).status, 403, `${method} ${path} csrf`);
    }
}

export async function pngBytes(color = { r: 20, g: 20, b: 20 }, size = 8) {
    const { default: sharp } = await import('sharp');
    return sharp({ create: { width: size, height: size, channels: 3, background: color } }).png().toBuffer();
}

export function assertLogsClean(logged, secrets) {
    const output = logged.join('\n');
    for (const secret of secrets) assert.equal(output.includes(String(secret)), false, `logs leaked ${String(secret).slice(0, 12)}…`);
}

// Personal data never reaches a log line: emails, phone numbers, quoted or
// pin-labelled PIN codes and Razorpay ids are rejected by pattern (a bare six-digit
// number is an amount in paise, so fixture PINs are checked by exact value), so a new log call that carries one
// fails whatever field it uses. extra lists exact values to look for as well
// (a street, a name); they are fixtures, never real data.
const personalData = [
    ['an email address', /[\w.+-]+@[\w-]+\.[\w.-]+/],
    ['a phone number', /(?<![\w.-])(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/],
    ['a PIN code', /"\d{6}"|\b(?:pin|pincode|postal\w*)\W{0,4}\d{6}\b/i],
    ['a Razorpay id', /\b(?:pay|order|rfnd|refund|plink)_(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,}\b/]
];

export function assertNoPersonalData(lines, extra = []) {
    for (const line of lines) {
        for (const [what, pattern] of personalData) assert.doesNotMatch(line, pattern, `a log line carries ${what}`);
        for (const value of extra) assert.equal(line.includes(value), false, `a log line carries ${value}`);
    }
}
