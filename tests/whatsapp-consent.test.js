import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { Categories } from '../src/models/categories.model.js';
import { Enquiry } from '../src/models/enquiry.model.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { password, testEnv, withApi } from './helpers/harness.js';

const hmac = (message, secret) => createHmac('sha256', secret).update(message).digest('hex');

test('WhatsApp consent: sign-up, profile, checkout and enquiry', async t => {
    await withApi('whatsapp_consent_test', { replSet: true }, async ctx => {
        const { request, customerCookie, customer, origin, razorpay } = ctx;
        const me = (path, options = {}) => request(path, { cookie: customerCookie, ...options });
        await User.updateOne({ _id: customer._id }, { $set: { phone: '9876543210' } });
        const stored = id => User.findById(id).select('whatsappOptIn whatsappOptInNumber whatsappOptInAt phone').lean();

        await t.test('sign-up records consent with its time, and defaults to none', async () => {
            const body = { username: 'wa-new', fullname: 'New Rider', email: 'wa-new@example.test', password, phone: '9876543210' };
            const optedIn = await request('/api/users/register', { method: 'POST', body: { ...body, whatsappOptIn: true } });
            assert.equal(optedIn.status, 201);
            assert.equal(optedIn.body.data.user.whatsappOptIn, true);
            const row = await stored(optedIn.body.data.user.id);
            assert.deepEqual([row.whatsappOptIn, row.whatsappOptInNumber, row.whatsappOptInAt instanceof Date], [true, '+919876543210', true]);
            const plain = await request('/api/users/register', {
                method: 'POST', body: { ...body, username: 'wa-plain', email: 'wa-plain@example.test' }
            });
            assert.equal(plain.body.data.user.whatsappOptIn, false);
            assert.equal((await stored(plain.body.data.user.id)).whatsappOptInAt, null);
            for (const whatsappOptIn of ['true', 1]) {
                const bad = await request('/api/users/register', {
                    method: 'POST', body: { ...body, username: 'wa-bad', email: 'wa-bad@example.test', whatsappOptIn }
                });
                assert.equal(bad.status, 400, JSON.stringify(whatsappOptIn));
            }
            const { phone, ...noPhone } = body;
            const missing = await request('/api/users/register', {
                method: 'POST', body: { ...noPhone, username: 'wa-nophone', email: 'wa-nophone@example.test', whatsappOptIn: true }
            });
            assert.equal(missing.status, 400, 'consent needs a profile phone to bind to');
            assert.equal(missing.body.errors[0].field, 'whatsappOptIn');
            assert.equal(await User.exists({ username: 'wa-nophone' }), null);
        });

        await t.test('the profile changes consent, keeps the time when nothing changes, and rejects non-booleans', async () => {
            const patch = body => me('/api/users/me', { method: 'PATCH', body });
            assert.equal((await patch({ whatsappOptIn: 'yes' })).status, 400);
            const on = await patch({ whatsappOptIn: true });
            assert.equal(on.status, 200);
            assert.equal(on.body.data.user.whatsappOptIn, true);
            const first = (await stored(customer._id)).whatsappOptInAt;
            await new Promise(resolve => setTimeout(resolve, 5));
            assert.equal((await patch({ whatsappOptIn: true })).status, 200);
            assert.deepEqual((await stored(customer._id)).whatsappOptInAt, first, 'repeating consent keeps the original time');
            const off = await patch({ whatsappOptIn: false });
            assert.equal(off.body.data.user.whatsappOptIn, false);
            assert.ok((await stored(customer._id)).whatsappOptInAt > first);
            assert.equal((await me('/api/users/me')).body.data.user.whatsappOptIn, false);
            assert.equal((await stored(customer._id)).whatsappOptInNumber, null, 'opting out clears the bound number');
            assert.equal((await request('/api/users/me', { method: 'PATCH', body: { whatsappOptIn: true } })).status, 401);
            await patch({ whatsappOptIn: true });
            assert.equal((await stored(customer._id)).whatsappOptInNumber, '+919876543210');
            const moved = await patch({ phone: '+919123456780' });
            assert.equal(moved.body.data.user.whatsappOptIn, false, 'a new phone ends consent given for the old one');
            assert.equal((await stored(customer._id)).whatsappOptInNumber, null);
            const rebound = await patch({ phone: '9876543210', whatsappOptIn: true });
            assert.equal(rebound.body.data.user.whatsappOptIn, true);
            assert.equal((await stored(customer._id)).whatsappOptInNumber, '+919876543210');
            await User.updateOne({ _id: customer._id }, { $set: { phone: null } });
            const noPhone = await patch({ whatsappOptIn: false });
            assert.equal(noPhone.status, 200);
            assert.equal((await patch({ whatsappOptIn: true })).status, 400, 'no phone, no consent');
            await User.updateOne({ _id: customer._id }, { $set: { phone: '9876543210' } });
            await patch({ whatsappOptIn: false });
            assert.equal((await me('/api/users/me', { method: 'PATCH', body: { whatsappOptIn: true }, csrf: false })).status, 403);
        });

        await t.test('checkout saves consent without stopping the paid cart from clearing', async () => {
            const category = await Categories.create({ name: 'Consent fixtures' });
            await Product.create({
                name: 'fender', slug: 'fender', category: category._id, price: 500, stock: 3, publicationState: 'published',
                publicCatalog: { name: 'fender', category: category._id, availability: 'in_stock', price: { amount: 500, currency: 'INR' } }
            });
            const addressId = (await me('/api/users/me/addresses', {
                method: 'POST', body: {
                    recipientName: 'Test Rider', phone: '9876543210', addressLine1: '1 Test Street', locality: 'Indiranagar',
                    cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560038'
                }
            })).body.data.addresses[0].id;
            await me('/api/users/me/cart/fender', { method: 'PUT', body: { quantity: 1 } });
            const pay = body => me('/api/users/me/checkout/payment', { method: 'POST', body: { addressId, expectedTotalPaise: 55000, attemptKey: randomUUID(), ...body } });
            assert.equal((await pay({ whatsappOptIn: 'true' })).status, 400);
            assert.equal((await stored(customer._id)).whatsappOptIn, false, 'a rejected request changes nothing');
            const started = await pay({ whatsappOptIn: true });
            assert.equal(started.status, 201);
            assert.equal((await stored(customer._id)).whatsappOptIn, true);
            const payment = razorpay.pay(started.body.data.razorpay.razorpayOrderId);
            const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } }, created_at: Date.now() });
            const hook = await fetch(origin + '/api/webhooks/razorpay', {
                method: 'POST', body: raw,
                headers: { 'Content-Type': 'application/json', 'X-Razorpay-Event-Id': randomUUID(), 'X-Razorpay-Signature': hmac(raw, testEnv.RAZORPAY_WEBHOOK_SECRET) }
            });
            assert.equal(hook.status, 200);
            assert.equal((await me(`/api/users/me/orders/${started.body.data.order.id}`)).body.data.order.status, 'paid');
            assert.deepEqual((await me('/api/users/me/cart')).body.data.items, [], 'the paid cart cleared');
        });

        await t.test('an enquiry form saves consent on the customer, never on the enquiry', async () => {
            await User.updateOne({ _id: customer._id }, { $set: { whatsappOptIn: false } });
            const form = whatsappOptIn => {
                const data = new FormData();
                for (const [key, value] of Object.entries({ modelName: 'Z900', year: '2021', part: 'Tank cover', finish: 'gloss_twill' })) data.set(key, value);
                if (whatsappOptIn !== undefined) data.set('whatsappOptIn', whatsappOptIn);
                return data;
            };
            const send = whatsappOptIn => me('/api/users/me/enquiries', { method: 'POST', body: form(whatsappOptIn) });
            assert.equal((await send('maybe')).status, 400);
            assert.equal((await stored(customer._id)).whatsappOptIn, false);
            const created = await send('true');
            assert.equal(created.status, 201);
            assert.equal((await stored(customer._id)).whatsappOptIn, true);
            const enquiry = await Enquiry.findById(created.body.data.enquiry.id).lean();
            assert.equal('whatsappOptIn' in enquiry, false);
            assert.equal((await send(undefined)).status, 201);
            assert.equal((await stored(customer._id)).whatsappOptIn, true, 'omitting the field leaves consent alone');
            assert.equal((await send('false')).status, 201);
            assert.equal((await stored(customer._id)).whatsappOptIn, false);
        });
    });
});
