import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { Categories } from '../src/models/categories.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { StockMovement } from '../src/models/stock-movement.model.js';
import { assertCustomerGuards, assertLogsClean, code, testEnv, withApi } from './helpers/harness.js';

const hmac = (message, secret) => createHmac('sha256', secret).update(message).digest('hex');

test('Buy Now, wishlist to cart and guest checkout readiness', async t => {
    await withApi('buy_now_test', { replSet: true }, async ctx => {
        const { request, customerCookie, origin, razorpay } = ctx;
        const category = await Categories.create({ name: 'Buy now fixtures' });
        const product = (slug, stock, amount = 1000, availability = 'in_stock') => Product.create({
            name: slug, slug, category: category._id, price: amount, stock, publicationState: 'published',
            publicCatalog: { name: slug, category: category._id, availability, price: { amount, currency: 'INR' } }
        });
        const tank = await product('tank-cover', 5);
        await product('fender', 1, 500);
        await product('sold-out-panel', 0, 700, 'out_of_stock');
        const me = (path, options = {}) => request(path, { cookie: customerCookie, ...options });
        const post = (path, body) => me(path, { method: 'POST', body });
        const addressId = (await post('/api/users/me/addresses', {
            recipientName: 'Test Rider', phone: '9876543210', addressLine1: '1 Test Street', locality: 'Indiranagar',
            cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560038'
        })).body.data.addresses[0].id;
        await me('/api/users/me/cart/fender', { method: 'PUT', body: { quantity: 1 } });
        const cartSlugs = async () => (await me('/api/users/me/cart')).body.data.items.map(item => [item.product.slug, item.quantity]);
        const payWebhook = async razorpayOrderId => {
            const payment = razorpay.pay(razorpayOrderId);
            const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } }, created_at: Date.now() });
            const response = await fetch(origin + '/api/webhooks/razorpay', {
                method: 'POST', body: raw,
                headers: { 'Content-Type': 'application/json', 'X-Razorpay-Event-Id': randomUUID(), 'X-Razorpay-Signature': hmac(raw, testEnv.RAZORPAY_WEBHOOK_SECRET) }
            });
            assert.equal(response.status, 200);
        };

        await t.test('a Buy Now quote prices one product and ignores the cart', async () => {
            const quote = await post('/api/users/me/checkout/quote', { addressId, buyNow: { slug: 'tank-cover', quantity: 2 } });
            assert.equal(quote.status, 200);
            assert.deepEqual(quote.body.data, {
                status: 'quoted', reason: null, currency: 'INR', subtotalPaise: 200000, discountPaise: 0,
                shippingPaise: 5000, totalPaise: 205000, coupon: null
            });
            for (const buyNow of [{ slug: 'tank-cover' }, { slug: 'tank-cover', quantity: 0 }, { slug: 'Tank Cover', quantity: 1 },
                { slug: 'tank-cover', quantity: 1, extra: true }, 'tank-cover', [1]]) {
                assert.equal((await post('/api/users/me/checkout/quote', { addressId, buyNow })).status, 400, JSON.stringify(buyNow));
            }
            const tooMany = await post('/api/users/me/checkout/quote', { addressId, buyNow: { slug: 'tank-cover', quantity: 6 } });
            assert.equal(tooMany.body.data.reason, 'cart_unavailable');
            const missing = await post('/api/users/me/checkout/quote', { addressId, buyNow: { slug: 'no-such-part', quantity: 1 } });
            assert.equal(missing.body.data.reason, 'cart_unavailable');
        });

        await t.test('a Buy Now payment reserves only that product and leaves the cart alone', async () => {
            const attemptKey = randomUUID();
            const started = await post('/api/users/me/checkout/payment', {
                addressId, expectedTotalPaise: 205000, attemptKey, buyNow: { slug: 'tank-cover', quantity: 2 }
            });
            assert.equal(started.status, 201);
            const order = started.body.data.order;
            assert.deepEqual(order.items.map(item => [item.slug, item.quantity]), [['tank-cover', 2]]);
            assert.equal((await Product.findById(tank._id).lean()).stock, 3);
            const stored = await Order.findById(order.id).lean();
            assert.equal(stored.source, 'buy_now');
            const changed = await post('/api/users/me/checkout/payment', {
                addressId, expectedTotalPaise: 999, attemptKey: randomUUID(), buyNow: { slug: 'tank-cover', quantity: 2 }
            });
            assert.equal(changed.status, 409);
            await payWebhook(started.body.data.razorpay.razorpayOrderId);
            assert.equal((await me(`/api/users/me/orders/${order.id}`)).body.data.order.status, 'paid');
            assert.deepEqual(await cartSlugs(), [['fender', 1]], 'the cart survives a Buy Now purchase');
            const movements = await StockMovement.find({ product: tank._id }).lean();
            assert.deepEqual(movements.map(entry => [entry.reason, entry.delta, entry.stockAfter, entry.refId]),
                [['order_reserved', -2, 3, order.id]]);
        });

        await t.test('canceling an unpaid Buy Now order releases its stock and records it', async () => {
            const started = await post('/api/users/me/checkout/payment', {
                addressId, expectedTotalPaise: 105000, attemptKey: randomUUID(), buyNow: { slug: 'tank-cover', quantity: 1 }
            });
            assert.equal(started.status, 201);
            const id = started.body.data.order.id;
            const canceled = await me(`/api/users/me/orders/${id}/cancel`, { method: 'POST' });
            assert.equal(canceled.body.data.order.status, 'canceled');
            assert.equal((await Product.findById(tank._id).lean()).stock, 3);
            const reasons = (await StockMovement.find({ refId: id }).sort({ createdAt: 1, _id: 1 }).lean()).map(entry => [entry.reason, entry.delta]);
            assert.deepEqual(reasons, [['order_reserved', -1], ['order_released', 1]]);
        });

        await t.test('a cart checkout still clears the purchased cart', async () => {
            const started = await post('/api/users/me/checkout/payment', { addressId, expectedTotalPaise: 55000, attemptKey: randomUUID() });
            assert.equal(started.status, 201);
            await payWebhook(started.body.data.razorpay.razorpayOrderId);
            assert.deepEqual(await cartSlugs(), []);
            assert.equal((await Order.findById(started.body.data.order.id).lean()).source, 'cart');
        });

        await t.test('a wishlist product moves into the cart in one step', async () => {
            const path = '/api/users/me/wishlist/tank-cover/move-to-cart';
            await assertCustomerGuards(ctx, path, { method: 'POST' });
            assert.equal((await post(path)).status, 404, 'not in the wishlist');
            await me('/api/users/me/wishlist/tank-cover', { method: 'PUT' });
            await me('/api/users/me/wishlist/sold-out-panel', { method: 'PUT' });
            for (const body of [{ quantity: 0 }, { quantity: 100 }, { quantity: 1, note: 'x' }]) {
                assert.equal((await post(path, body)).status, 400, JSON.stringify(body));
            }
            assert.equal((await me(path, { method: 'POST', body: 'quantity=1', headers: { 'Content-Type': 'text/plain' } })).status, 415);
            const requestId = randomUUID();
            const moved = await me(path, { method: 'POST', body: { quantity: 2 }, headers: { 'X-Request-Id': requestId } });
            assert.equal(moved.status, 200);
            assert.equal(moved.headers.get('x-request-id'), requestId);
            assert.deepEqual(moved.body.data.cart.items.map(item => [item.product.slug, item.quantity]), [['tank-cover', 2]]);
            assert.deepEqual(moved.body.data.wishlist.items.map(item => item.slug), ['sold-out-panel']);
            const soldOut = await post('/api/users/me/wishlist/sold-out-panel/move-to-cart');
            assert.equal(soldOut.status, 409);
            assert.equal(code(soldOut), 'not_in_stock');
            assert.deepEqual((await me('/api/users/me/wishlist')).body.data.items.map(item => item.slug), ['sold-out-panel'],
                'a rejected move changes nothing');
        });

        await t.test('guests can price their cart and check a PIN before signing in', async () => {
            const added = await request('/api/cart/tank-cover', { method: 'PUT', body: { quantity: 1 } });
            const guest = added.headers.getSetCookie()[0].split(';')[0];
            const quote = body => request('/api/cart/quote', { method: 'POST', body, cookie: guest });
            const priced = await quote({ pincode: '560038' });
            assert.equal(priced.status, 200);
            assert.deepEqual([priced.body.data.status, priced.body.data.subtotalPaise, priced.body.data.totalPaise], ['quoted', 100000, 105000]);
            assert.equal((await request('/api/cart/quote', { method: 'POST', body: { pincode: '560038' } })).body.data.reason, 'empty_cart');
            for (const body of [{}, { pincode: '012345' }, { pincode: 560038 }, { pincode: '560038', addressId: 'x' }]) {
                assert.equal((await quote(body)).status, 400, JSON.stringify(body));
            }
            assert.equal((await request('/api/cart/quote', { method: 'POST', body: { pincode: '560038' }, cookie: guest, csrf: false })).status, 403);

            const check = await request('/api/checkout/serviceability?pincode=560038');
            assert.equal(check.status, 200);
            assert.equal(check.headers.get('cache-control'), 'no-store');
            assert.deepEqual(check.body.data, { pincode: '560038', serviceable: true, reason: null, shippingPaise: 5000 });
            for (const query of ['', '?pincode=12', '?pincode=560038&x=1', '?pincode=560038&pincode=560001']) {
                assert.equal((await request(`/api/checkout/serviceability${query}`)).status, 400, query);
            }
        });

        await t.test('serviceability follows the configured PIN list', async () => {
            const previous = process.env.CHECKOUT_SERVICEABLE_PINCODES;
            try {
                process.env.CHECKOUT_SERVICEABLE_PINCODES = '560001,560002';
                assert.deepEqual((await request('/api/checkout/serviceability?pincode=110001')).body.data,
                    { pincode: '110001', serviceable: false, reason: 'destination_not_serviceable', shippingPaise: null });
                assert.equal((await request('/api/checkout/serviceability?pincode=560002')).body.data.serviceable, true);
                process.env.CHECKOUT_SERVICEABLE_PINCODES = 'bad';
                assert.equal((await request('/api/checkout/serviceability?pincode=560002')).body.data.reason, 'shipping_not_configured');
            } finally {
                process.env.CHECKOUT_SERVICEABLE_PINCODES = previous;
            }
        });

        await t.test('logs carry no addresses, PINs or product names', () => {
            assertLogsClean(ctx.logged, ['560038', 'Indiranagar', '9876543210', 'tank-cover']);
        });
    });
});
