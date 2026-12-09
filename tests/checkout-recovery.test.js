import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { Categories } from '../src/models/categories.model.js';
import { Coupon } from '../src/models/coupon.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { StockMovement } from '../src/models/stock-movement.model.js';
import { User } from '../src/models/user.model.js';
import { sweepExpiredReservations } from '../src/services/checkout/checkout-expiration.js';
import { assertLogsClean, password, testEnv, withApi } from './helpers/harness.js';

async function withRecoveryCheckout(name, run, stock = 3) {
    await withApi(name, { replSet: true }, async ctx => {
        const { request } = ctx;
        const category = await Categories.create({ name: 'Recovery fixtures' });
        const product = await Product.create({
            name: 'Recovery panel', slug: 'recovery-panel', category: category._id, price: 1000, stock,
            publicationState: 'published',
            publicCatalog: { name: 'Recovery panel', category: category._id, availability: 'in_stock', price: { amount: 1000, currency: 'INR' } }
        });
        const coupon = await Coupon.create({ code: 'RECOVERY', kind: 'fixed', value: 1000, usageLimit: 2, perCustomerLimit: 2 });
        const setCart = (cookie, quantity) => request('/api/users/me/cart/recovery-panel', { method: 'PUT', cookie, body: { quantity } });

        async function reserve(cookie, { withCoupon = true } = {}) {
            const address = await request('/api/users/me/addresses', { method: 'POST', cookie, body: {
                recipientName: 'Test Rider', phone: '9876543210', addressLine1: '1 Test Street', locality: 'Test Locality',
                cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560001'
            } });
            assert.equal(address.status, 201);
            assert.equal((await setCart(cookie, 1)).status, 200);
            const checkout = await request('/api/users/me/checkout/payment', { method: 'POST', cookie, body: {
                addressId: address.body.data.addresses[0].id, expectedTotalPaise: withCoupon ? 104000 : 105000,
                attemptKey: randomUUID(), ...(withCoupon && { couponCode: coupon.code })
            } });
            assert.equal(checkout.status, 201, checkout.body?.errors?.[0]?.code);
            return checkout.body.data;
        }

        const inventory = async () => ({
            stock: (await Product.findById(product._id).lean()).stock,
            couponUses: (await Coupon.findById(coupon._id).lean()).usedCount
        });
        await run({ ...ctx, reserve, setCart, inventory });
    });
}

function verify(request, cookie, checkout, payment) {
    const razorpayOrderId = checkout.razorpay.razorpayOrderId;
    return request(`/api/users/me/orders/${checkout.order.id}/verify`, {
        method: 'POST', cookie, body: {
            razorpayOrderId, razorpayPaymentId: payment.id,
            razorpaySignature: createHmac('sha256', testEnv.RAZORPAY_KEY_SECRET)
                .update(`${razorpayOrderId}|${payment.id}`).digest('hex')
        }
    });
}

function captureWebhook(request, payment) {
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } } });
    return request('/api/webhooks/razorpay', { method: 'POST', csrf: false, body, headers: {
        'Content-Type': 'application/json', 'X-Razorpay-Event-Id': randomUUID(),
        'X-Razorpay-Signature': createHmac('sha256', testEnv.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex')
    } });
}

async function expireOrder(id) {
    const past = new Date(Date.now() - 60_000);
    const stored = await Order.findById(id).select('_id').lean();
    const result = await Order.collection.updateOne({ _id: stored._id }, { $set: { expiresAt: past, nextSweepAt: past } });
    assert.equal(result.modifiedCount, 1);
}

async function assertPaidInBothLists(request, customerCookie, ownerCookie, id) {
    for (const [path, cookie] of [['/api/users/me/orders', customerCookie], ['/api/owner/orders?status=paid', ownerCookie]]) {
        const response = await request(path, { cookie });
        assert.equal(response.status, 200);
        assert.equal(response.body.data.orders.find(order => order.id === id)?.status, 'paid');
    }
}

test('expiry sweep recovers a captured checkout and releases an unpaid checkout exactly once', async t => {
    await withRecoveryCheckout('recovery', async ({ request, login, customerCookie, ownerCookie, razorpay, reserve, inventory }) => {
        await User.create({ username: 'unpaid-rider', fullname: 'Test Rider', email: 'unpaid@example.test', password });
        const unpaidCookie = await login('unpaid-rider');
        const processing = await reserve(customerCookie);
        const unpaid = await reserve(unpaidCookie);
        const providerOrderId = processing.razorpay.razorpayOrderId;
        const payment = razorpay.pay(providerOrderId, 'authorized');
        const verified = await verify(request, customerCookie, processing, payment);
        assert.equal(verified.status, 200);
        assert.equal(verified.body.data.order.status, 'payment_processing');

        async function orderState(id) {
            const order = await Order.findById(id).lean();
            const movements = await StockMovement.find({ refType: 'order', refId: id }).lean();
            return {
                status: order.status, reservation: order.reservationState, revision: order.paymentRevision,
                paid: order.isPaid && order.paidAt instanceof Date,
                movements: movements.map(({ reason, delta }) => ({ reason, delta })).sort((a, b) => a.delta - b.delta)
            };
        }

        async function snapshot() {
            return {
                processing: await orderState(processing.order.id), unpaid: await orderState(unpaid.order.id),
                ...await inventory()
            };
        }

        const before = await snapshot();
        const reserved = [{ reason: 'order_reserved', delta: -1 }];
        assert.deepEqual([before.processing.status, before.unpaid.status], ['payment_processing', 'pending_payment']);
        for (const order of [before.processing, before.unpaid]) {
            assert.equal(order.reservation, 'reserved');
            assert.equal(order.paid, false);
            assert.deepEqual(order.movements, reserved);
        }
        assert.deepEqual([before.stock, before.couponUses], [1, 2]);

        await expireOrder(processing.order.id);
        await expireOrder(unpaid.order.id);
        // The fake stores this object by reference. Razorpay now reports capture without another callback.
        payment.status = 'captured';
        const { items } = await razorpay.orders.fetchPayments(providerOrderId);
        assert.ok(items.some(item => item.id === payment.id && item.order_id === providerOrderId &&
            item.status === 'captured' && item.amount === processing.order.totalPaise && item.currency === processing.order.currency));
        assert.deepEqual(await sweepExpiredReservations(), { attempted: 2, failed: 0 });
        const firstSweep = await snapshot();
        razorpay.pay(unpaid.razorpay.razorpayOrderId, 'captured');
        await sweepExpiredReservations();
        const secondSweep = await snapshot();

        t.diagnostic(`Before sweep ${JSON.stringify(before)}`);
        t.diagnostic(`After first sweep ${JSON.stringify(firstSweep)}`);
        t.diagnostic(`After second sweep ${JSON.stringify(secondSweep)}`);

        await t.test('ordinary unpaid expiry releases one stock unit and one coupon use', () => {
            const expected = {
                status: 'canceled', reservation: 'released', revision: before.unpaid.revision + 1, paid: false,
                movements: [...reserved, { reason: 'order_released', delta: 1 }]
            };
            for (const state of [firstSweep, secondSweep]) {
                assert.deepEqual(state.unpaid, expected);
                assert.deepEqual([state.stock, state.couponUses], [2, 1]);
            }
        });

        await t.test('matching capture settles the processing order once and retains its stock and coupon use', async () => {
            const expected = {
                status: 'paid', reservation: 'consumed', revision: before.processing.revision + 1, paid: true,
                movements: reserved
            };
            for (const state of [firstSweep, secondSweep]) {
                assert.deepEqual(state.processing, expected);
                assert.deepEqual([state.stock, state.couponUses], [2, 1]);
            }
            await assertPaidInBothLists(request, customerCookie, ownerCookie, processing.order.id);
            assert.deepEqual((await request('/api/users/me/cart', { cookie: customerCookie })).body.data.items, []);
        });
    });
});

test('expiry sweep retries unresolved payments and settles once when callbacks race it', async t => {
    await withRecoveryCheckout('recovery-race', async ({ request, customerCookie, ownerCookie, razorpay, reserve, setCart, inventory }) => {
        const fetchPayments = razorpay.orders.fetchPayments;
        const fetchPayment = razorpay.payments.fetch;
        for (const callback of ['verify', 'webhook']) {
            await t.test(`sweep racing ${callback} settles once`, async race => {
                const checkout = await reserve(customerCookie);
                const { id } = checkout.order;
                const payment = razorpay.pay(checkout.razorpay.razorpayOrderId, 'authorized');
                const authorized = await verify(request, customerCookie, checkout, payment);
                assert.equal(authorized.status, 200);
                assert.equal(authorized.body.data.order.status, 'payment_processing');
                const before = await Order.findById(id).lean();
                const reservedInventory = await inventory();
                await expireOrder(id);

                if (callback === 'verify') {
                    await race.test('authorization, unavailable provider and mismatched capture keep the lease retryable', async () => {
                        const amount = payment.amount;
                        for (const observation of ['authorized', 'unavailable', 'mismatch']) {
                            await expireOrder(id);
                            if (observation === 'unavailable') razorpay.orders.fetchPayments = async () => { throw new Error('Fake unavailable'); };
                            if (observation === 'mismatch') Object.assign(payment, { status: 'captured', amount: amount - 1 });
                            try {
                                await sweepExpiredReservations();
                            } finally {
                                razorpay.orders.fetchPayments = fetchPayments;
                            }
                            const current = await Order.findById(id).lean();
                            assert.deepEqual([current.status, current.reservationState, current.paymentRevision],
                                ['payment_processing', 'reserved', before.paymentRevision], observation);
                            assert.ok(current.nextSweepAt > new Date(), observation);
                            assert.deepEqual(await inventory(), reservedInventory, observation);
                        }
                        payment.amount = amount;
                    });
                    await expireOrder(id);
                } else {
                    assert.equal((await setCart(customerCookie, 2)).status, 200);
                }
                payment.status = 'captured';

                const workerReading = Promise.withResolvers();
                const releaseWorker = Promise.withResolvers();
                const callbackReading = Promise.withResolvers();
                const releaseCallback = Promise.withResolvers();
                razorpay.orders.fetchPayments = async orderId => {
                    workerReading.resolve();
                    await releaseWorker.promise;
                    return fetchPayments(orderId);
                };
                if (callback === 'webhook') {
                    razorpay.payments.fetch = async paymentId => {
                        callbackReading.resolve();
                        await releaseCallback.promise;
                        return fetchPayment(paymentId);
                    };
                }
                const sweep = sweepExpiredReservations();
                let completion;
                try {
                    await Promise.race([workerReading.promise, sweep.then(() => assert.fail('worker did not check payment'))]);
                    if (callback === 'verify') {
                        completion = verify(request, customerCookie, checkout, payment);
                    } else {
                        completion = captureWebhook(request, payment);
                        await Promise.race([callbackReading.promise, completion.then(() => assert.fail('webhook did not check payment'))]);
                        releaseWorker.resolve();
                        await sweep;
                        assert.equal((await Order.findById(id).lean()).status, 'paid');
                        releaseCallback.resolve();
                    }
                    const response = await completion;
                    assert.equal(response.status, 200);
                    if (callback === 'verify') assert.equal(response.body.data.order.status, 'paid');
                    else assert.deepEqual(response.body.data, { received: true });
                } finally {
                    releaseWorker.resolve();
                    releaseCallback.resolve();
                    await Promise.allSettled([sweep, completion]);
                    razorpay.orders.fetchPayments = fetchPayments;
                    razorpay.payments.fetch = fetchPayment;
                }
                await sweep;

                const settled = await Order.findById(id).lean();
                assert.deepEqual([settled.status, settled.reservationState, settled.paymentRevision, settled.payment.razorpayPaymentId],
                    ['paid', 'consumed', before.paymentRevision + 1, payment.id]);
                assert.deepEqual(await inventory(), reservedInventory);
                const movements = await StockMovement.find({ refType: 'order', refId: id }).lean();
                assert.deepEqual(movements.map(({ reason, delta }) => [reason, delta]), [['order_reserved', -1]]);
                await assertPaidInBothLists(request, customerCookie, ownerCookie, id);
                const cart = await request('/api/users/me/cart', { cookie: customerCookie });
                assert.equal(cart.status, 200);
                assert.deepEqual(cart.body.data.items.map(({ product, quantity }) => [product.slug, quantity]),
                    callback === 'verify' ? [] : [['recovery-panel', 2]]);
            });
        }
    }, 4);
});

test('expiry sweep reports settlement failures and resolves payments that can no longer capture', async t => {
    await withRecoveryCheckout('recovery-failures', async ({ request, login, logged, razorpay, reserve, inventory }) => {
        const records = () => logged.flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
        const events = name => records().filter(record => record.event === name);

        async function processingOrder(username) {
            await User.create({ username, fullname: 'Test Rider', email: `${username}@example.test`, password });
            const cookie = await login(username);
            const checkout = await reserve(cookie, { withCoupon: false });
            const payment = razorpay.pay(checkout.razorpay.razorpayOrderId, 'authorized');
            const verified = await verify(request, cookie, checkout, payment);
            assert.equal(verified.status, 200);
            assert.equal(verified.body.data.order.status, 'payment_processing');
            await expireOrder(checkout.order.id);
            return { id: checkout.order.id, payment, before: await Order.findById(checkout.order.id).lean() };
        }

        await t.test('an unavailable provider is logged as a warning without order data', async () => {
            const { id, before } = await processingOrder('rider-unavailable');
            const fetchPayments = razorpay.orders.fetchPayments;
            razorpay.orders.fetchPayments = async () => { throw new Error('Fake unavailable'); };
            try {
                assert.deepEqual(await sweepExpiredReservations(), { attempted: 1, failed: 1 });
            } finally {
                razorpay.orders.fetchPayments = fetchPayments;
            }
            assert.deepEqual(await sweepExpiredReservations(), { attempted: 0, failed: 0 }, 'the failed order keeps its lease');
            const current = await Order.findById(id).lean();
            assert.deepEqual([current.status, current.reservationState, current.paymentRevision],
                ['payment_processing', 'reserved', before.paymentRevision]);
            const [warning] = events('payment.expiry_settlement_failed');
            assert.equal(warning?.level, 'warn');
            assert.equal(warning.orderStatus, 'payment_processing');
            assert.equal(typeof warning.reason, 'string');
            assertLogsClean(logged, [id, before.payment.razorpayOrderId, before.user]);
        });

        await t.test('a mismatched capture is flagged for reconciliation and backed off', async () => {
            const { id, payment, before } = await processingOrder('rider-mismatch');
            Object.assign(payment, { status: 'captured', amount: payment.amount - 1 });
            const reserved = await inventory();
            await sweepExpiredReservations();
            const current = await Order.findById(id).lean();
            assert.deepEqual([current.status, current.reservationState, current.paymentRevision],
                ['payment_processing', 'reserved', before.paymentRevision]);
            assert.ok(current.reconciliationRequiredAt instanceof Date);
            assert.ok(current.nextSweepAt > new Date(Date.now() + 30 * 60_000), 'flagged order is not retried every lease');
            assert.deepEqual(await inventory(), reserved);
            assert.equal(events('checkout.payment_reconciliation_required').at(-1)?.level, 'warn');
            assertLogsClean(logged, [id, payment.id]);
        });

        await t.test('a reservation whose every payment failed is released once', async () => {
            const { id, payment, before } = await processingOrder('rider-failed');
            payment.status = 'failed';
            const reserved = await inventory();
            await sweepExpiredReservations();
            await expireOrder(id).catch(() => {});
            await sweepExpiredReservations();
            const current = await Order.findById(id).lean();
            assert.deepEqual([current.status, current.reservationState, current.paymentRevision, current.isPaid],
                ['canceled', 'released', before.paymentRevision + 1, false]);
            assert.equal((await inventory()).stock, reserved.stock + 1);
            const movements = await StockMovement.find({ refType: 'order', refId: id }).lean();
            assert.deepEqual(movements.map(({ reason, delta }) => [reason, delta]).sort((a, b) => a[1] - b[1]),
                [['order_reserved', -1], ['order_released', 1]]);
        });

        await t.test('a refunded payment without a capture is flagged, not released', async () => {
            const { id, payment, before } = await processingOrder('rider-refunded');
            payment.status = 'refunded';
            const reserved = await inventory();
            await sweepExpiredReservations();
            const current = await Order.findById(id).lean();
            assert.deepEqual([current.status, current.reservationState, current.paymentRevision],
                ['payment_processing', 'reserved', before.paymentRevision]);
            assert.ok(current.reconciliationRequiredAt instanceof Date);
            assert.deepEqual(await inventory(), reserved);
        });
    }, 6);
});

test('expiry sweep leaves orders that callbacks already settled or that are not linked', async t => {
    await withRecoveryCheckout('recovery-ordering', async ({ request, customerCookie, razorpay, reserve, inventory }) => {
        const movements = async id => (await StockMovement.find({ refType: 'order', refId: id }).lean())
            .map(({ reason, delta }) => [reason, delta]).sort((a, b) => a[1] - b[1]);

        await t.test('a webhook that settles first leaves nothing for the sweep', async () => {
            const checkout = await reserve(customerCookie);
            const { id } = checkout.order;
            const payment = razorpay.pay(checkout.razorpay.razorpayOrderId, 'authorized');
            assert.equal((await verify(request, customerCookie, checkout, payment)).status, 200);
            const before = await Order.findById(id).lean();
            const reserved = await inventory();
            await expireOrder(id);
            payment.status = 'captured';
            const webhook = await captureWebhook(request, payment);
            assert.equal(webhook.status, 200);
            assert.deepEqual(await sweepExpiredReservations(), { attempted: 0, failed: 0 });
            const settled = await Order.findById(id).lean();
            assert.deepEqual([settled.status, settled.reservationState, settled.paymentRevision],
                ['paid', 'consumed', before.paymentRevision + 1]);
            assert.deepEqual(await inventory(), reserved);
            assert.deepEqual(await movements(id), [['order_reserved', -1]]);
        });

        await t.test('a capture that arrives after the sweep released the order is flagged, not paid', async () => {
            const checkout = await reserve(customerCookie, { withCoupon: false });
            const { id } = checkout.order;
            await expireOrder(id);
            assert.deepEqual(await sweepExpiredReservations(), { attempted: 1, failed: 0 });
            const released = await Order.findById(id).lean();
            assert.equal(released.status, 'canceled');
            const afterRelease = await inventory();
            const late = razorpay.pay(checkout.razorpay.razorpayOrderId, 'captured');
            const webhook = await captureWebhook(request, late);
            assert.equal(webhook.status, 200);
            const current = await Order.findById(id).lean();
            assert.deepEqual([current.status, current.reservationState, current.paymentRevision, current.isPaid ?? false],
                ['canceled', 'released', released.paymentRevision, false]);
            assert.ok(current.reconciliationRequiredAt instanceof Date);
            assert.deepEqual(await inventory(), afterRelease, 'stock is not taken twice');
            assert.deepEqual(await movements(id), [['order_reserved', -1], ['order_released', 1]]);
        });

        await t.test('an expired payment_processing order that is not linked is left alone', async () => {
            const checkout = await reserve(customerCookie, { withCoupon: false });
            const { id } = checkout.order;
            const payment = razorpay.pay(checkout.razorpay.razorpayOrderId, 'authorized');
            assert.equal((await verify(request, customerCookie, checkout, payment)).status, 200);
            const stored = await Order.findById(id).select('_id').lean();
            await Order.collection.updateOne({ _id: stored._id }, { $set: { creationState: 'creating' } });
            await expireOrder(id);
            const before = await Order.findById(id).lean();
            payment.status = 'captured';
            assert.deepEqual(await sweepExpiredReservations(), { attempted: 0, failed: 0 });
            const current = await Order.findById(id).lean();
            assert.deepEqual([current.status, current.reservationState, current.paymentRevision, String(current.nextSweepAt)],
                ['payment_processing', 'reserved', before.paymentRevision, String(before.nextSweepAt)]);
        });
    }, 4);
});
