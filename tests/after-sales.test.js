import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { AuditLog } from '../src/models/audit-log.model.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { CustomOrder } from '../src/models/custom-order.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { Refund } from '../src/models/refund.model.js';
import { StockMovement } from '../src/models/stock-movement.model.js';
import { Notification } from '../src/models/notification.model.js';
import { User } from '../src/models/user.model.js';
import { assertCustomerGuards, assertLogsClean, assertOwnerGuards, code, newId, password, pngBytes, withApi } from './helpers/harness.js';

const day = 86_400_000;

test('after-sales: cancellations, returns, exchanges, warranty claims and refunds', async t => {
    await withApi('after_sales_test', { replSet: true }, async ctx => {
        const { request, ownerCookie, customerCookie, customer } = ctx;
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const me = (path, options = {}) => request(path, { cookie: customerCookie, ...options });
        const makeProduct = (slug, warrantyMonths) => Product.create({
            name: slug, slug, category: new mongoose.Types.ObjectId(), price: 1, stock: 3, publicationState: 'published',
            publicCatalog: {
                name: slug, availability: 'in_stock', price: { amount: 1, currency: 'INR' },
                ...(warrantyMonths && { specs: { warranty: { months: warrantyMonths } } })
            }
        });
        const tank = await makeProduct('tank-cover', 12);
        const fairing = await makeProduct('fairing-panel', null);
        const order = async ({ fulfillment = 'unfulfilled', deliveredDaysAgo = 1, user = customer._id, status = 'paid' } = {}) => {
            const _id = new mongoose.Types.ObjectId();
            await Order.collection.insertOne({
                _id, checkoutVersion: 1, user, attemptKey: randomUUID(), addressId: newId(),
                deliveryAddress: { recipientName: 'After Sales Rider', stateOrUnionTerritory: 'Karnataka' }, currency: 'INR',
                items: [
                    { product: tank._id, name: 'Tank cover', slug: 'tank-cover', quantity: 2, unitPricePaise: 500000 },
                    { product: fairing._id, name: 'Fairing panel', slug: 'fairing-panel', quantity: 1, unitPricePaise: 300000 }
                ],
                subtotalPaise: 1300000, discountPaise: 0, shippingPaise: 5000, totalPaise: 1305000, status,
                reservationState: status === 'paid' ? 'consumed' : 'released',
                fulfillment: { status: fulfillment, updatedAt: new Date(Date.now() - (fulfillment === 'delivered' ? deliveredDaysAgo * day : 0)) },
                createdAt: new Date(), updatedAt: new Date()
            });
            return String(_id);
        };
        const ask = (orderId, body, options = {}) => me(`/api/users/me/orders/${orderId}/after-sales`, { method: 'POST', body, ...options });
        const decide = (id, body) => owner(`/api/owner/after-sales/${id}/decision`, { method: 'POST', body });
        const stockOf = async product => (await Product.findById(product).select('stock').lean()).stock;

        let canceledOrder, cancellation;
        await t.test('a customer cancels an unshipped order and the owner approves it', async () => {
            await AuthRateLimit.deleteMany({});
            canceledOrder = await order({ fulfillment: 'packed' });
            const path = `/api/users/me/orders/${canceledOrder}/after-sales`;
            await assertCustomerGuards(ctx, path, { method: 'POST', body: { kind: 'cancellation', reason: 'changed_mind' } });
            for (const body of [{ kind: 'refund', reason: 'other' }, { kind: 'cancellation', reason: 'bored' }, { kind: 'cancellation', reason: 'other', extra: 1 },
                { kind: 'cancellation', reason: 'other', items: [{ slug: 'tank-cover', quantity: 1 }] }, { kind: 'cancellation', reason: 'other', details: 'x'.repeat(2001) }]) {
                assert.equal((await ask(canceledOrder, body)).status, 400, JSON.stringify(body));
            }
            assert.equal((await ask(canceledOrder, 'kind=x', { headers: { 'Content-Type': 'text/plain' } })).status, 415);
            const requestId = randomUUID();
            const created = await ask(canceledOrder, { kind: 'cancellation', reason: 'changed_mind', details: 'Bought the wrong size.' }, { headers: { 'X-Request-Id': requestId } });
            assert.equal(created.status, 201);
            assert.equal(created.headers.get('x-request-id'), requestId);
            cancellation = created.body.data.request;
            assert.deepEqual([cancellation.kind, cancellation.status, cancellation.items.length, cancellation.refunds], ['cancellation', 'requested', 2, []]);
            assert.equal('restocked' in cancellation, false, 'owner-only field');
            assert.equal(code(await ask(canceledOrder, { kind: 'cancellation', reason: 'other' })), 'request_open');

            await assertOwnerGuards(ctx, `/api/owner/after-sales/${cancellation.id}/decision`, { method: 'POST', body: { decision: 'approve' } });
            assert.equal((await decide(cancellation.id, { decision: 'reject' })).status, 400, 'a rejection needs a note');
            assert.equal((await decide(cancellation.id, { decision: 'maybe' })).status, 400);
            const before = await stockOf(tank._id);
            const approved = await decide(cancellation.id, { decision: 'approve', note: 'Canceled before dispatch.' });
            assert.equal(approved.status, 200);
            const view = approved.body.data.request;
            assert.deepEqual([view.status, view.restocked, view.resolutionNote], ['completed', true, 'Canceled before dispatch.']);
            assert.deepEqual(view.timeline.map(entry => entry.status), ['requested', 'completed']);
            assert.equal(view.refunds.length, 1);
            assert.deepEqual([view.refunds[0].amountPaise, view.refunds[0].status, view.refunds[0].method], [1305000, 'pending', 'razorpay']);
            assert.equal(await stockOf(tank._id), before + 2, 'stock returned');
            assert.equal(await StockMovement.countDocuments({ reason: 'return_restock', refId: cancellation.id }), 2);
            assert.equal(code(await decide(cancellation.id, { decision: 'approve' })), 'invalid_transition');
            const fulfillment = await owner(`/api/owner/orders/${canceledOrder}/fulfillment`, {
                method: 'PATCH', body: { status: 'shipped', expectedUpdatedAt: (await Order.findById(canceledOrder).lean()).fulfillment.updatedAt.toISOString() }
            });
            assert.equal(code(fulfillment), 'order_canceled', 'a canceled order cannot ship');
            assert.ok(await AuditLog.exists({ action: 'after_sales.approved', targetId: cancellation.id }));
        });

        await t.test('shipped orders cannot be canceled and undelivered ones cannot be returned', async () => {
            await AuthRateLimit.deleteMany({});
            const shipped = await order({ fulfillment: 'shipped' });
            assert.equal(code(await ask(shipped, { kind: 'cancellation', reason: 'changed_mind' })), 'order_shipped');
            assert.equal(code(await ask(shipped, { kind: 'return', reason: 'changed_mind' })), 'order_not_delivered');
            assert.equal(code(await ask(canceledOrder, { kind: 'return', reason: 'other' })), 'order_canceled');
            const unpaid = await order({ status: 'canceled' });
            assert.equal(code(await ask(unpaid, { kind: 'cancellation', reason: 'other' })), 'order_not_paid');
            const other = await User.create({ username: 'as-other', fullname: 'Other', email: 'as-other@example.test', password });
            assert.equal((await ask(await order({ user: other._id }), { kind: 'cancellation', reason: 'other' })).status, 404);
            assert.equal((await ask(newId(), { kind: 'cancellation', reason: 'other' })).status, 404);
        });

        let returned;
        await t.test('a return with photos moves through approve, receive with restock and complete', async () => {
            await AuthRateLimit.deleteMany({});
            const delivered = await order({ fulfillment: 'delivered', deliveredDaysAgo: 2 });
            const form = new FormData();
            form.set('kind', 'return');
            form.set('reason', 'fitment_issue');
            form.set('items', JSON.stringify([{ slug: 'tank-cover', quantity: 1 }]));
            form.append('photos', new Blob([await pngBytes()], { type: 'image/png' }), 'one.png');
            const bad = new FormData();
            bad.set('kind', 'return');
            bad.set('reason', 'other');
            bad.append('photos', new Blob([Buffer.from('not an image')], { type: 'image/png' }), 'x.png');
            assert.equal((await ask(delivered, bad)).status, 400);
            for (const items of ['nope', '[]', JSON.stringify([{ slug: 'tank-cover', quantity: 3 }]), JSON.stringify([{ slug: 'brake-lever', quantity: 1 }]),
                JSON.stringify([{ slug: 'tank-cover', quantity: 1 }, { slug: 'tank-cover', quantity: 1 }])]) {
                const body = new FormData();
                body.set('kind', 'return');
                body.set('reason', 'other');
                body.set('items', items);
                assert.equal((await ask(delivered, body)).status, 400, items);
            }
            const created = await ask(delivered, form);
            assert.equal(created.status, 201);
            returned = created.body.data.request;
            assert.deepEqual(returned.items, [{ name: 'Tank cover', slug: 'tank-cover', quantity: 1 }]);
            assert.equal(returned.photoIds.length, 1);
            const photoPath = `/api/users/me/after-sales/${returned.id}/photos/${returned.photoIds[0]}`;
            const photo = await me(photoPath, { raw: true });
            assert.equal(photo.status, 200);
            assert.equal(photo.headers.get('content-type'), 'image/png');
            assert.deepEqual(Buffer.from(await photo.arrayBuffer()), await pngBytes());
            assert.equal((await owner(`/api/owner/after-sales/${returned.id}/photos/${returned.photoIds[0]}`, { raw: true })).status, 200);
            assert.equal((await me(`/api/users/me/after-sales/${returned.id}/photos/${newId()}`)).status, 404);

            assert.equal(code(await owner(`/api/owner/after-sales/${returned.id}/receive`, { method: 'POST', body: { restock: true } })), 'invalid_transition');
            assert.equal((await decide(returned.id, { decision: 'approve' })).body.data.request.status, 'approved');
            const before = await stockOf(tank._id);
            await assertOwnerGuards(ctx, `/api/owner/after-sales/${returned.id}/receive`, { method: 'POST', body: { restock: true } });
            assert.equal((await owner(`/api/owner/after-sales/${returned.id}/receive`, { method: 'POST', body: { restock: 'yes' } })).status, 400);
            const received = await owner(`/api/owner/after-sales/${returned.id}/receive`, { method: 'POST', body: { restock: true } });
            assert.deepEqual([received.body.data.request.status, received.body.data.request.restocked], ['received', true]);
            assert.equal(await stockOf(tank._id), before + 1);

            const refund = await owner('/api/owner/refunds', { method: 'POST', body: {
                sourceType: 'order', sourceId: delivered, requestId: returned.id, amountPaise: 500000, method: 'razorpay', status: 'processed', reference: 'rfnd_test_1'
            } });
            assert.equal(refund.status, 201);
            assert.equal(refund.body.data.refund.processedAt !== null, true);
            const completed = await owner(`/api/owner/after-sales/${returned.id}/complete`, { method: 'POST', body: { note: 'Refunded to the original card.' } });
            assert.equal(completed.body.data.request.status, 'completed');
            const mine = (await me(`/api/users/me/after-sales/${returned.id}`)).body.data.request;
            assert.equal(mine.refunds[0].reference, 'rfnd_test_1');
            assert.equal('note' in mine.refunds[0], false, 'owner refund notes stay private');
            assert.deepEqual(mine.timeline.map(entry => entry.status), ['requested', 'approved', 'received', 'completed']);
        });

        await t.test('the return window and warranty cover are enforced', async () => {
            await AuthRateLimit.deleteMany({});
            const late = await order({ fulfillment: 'delivered', deliveredDaysAgo: 10 });
            assert.equal(code(await ask(late, { kind: 'return', reason: 'changed_mind' })), 'return_window_closed');
            assert.equal(code(await ask(late, { kind: 'exchange', reason: 'wrong_item' })), 'return_window_closed');
            assert.equal((await owner('/api/owner/settings', { method: 'PATCH', body: { returnWindowDays: 14 } })).body.data.settings.returnWindowDays, 14);
            const exchange = await ask(late, { kind: 'exchange', reason: 'wrong_item', items: [{ slug: 'fairing-panel', quantity: 1 }] });
            assert.equal(exchange.status, 201);
            assert.equal((await me(`/api/users/me/after-sales/${exchange.body.data.request.id}/withdraw`, { method: 'POST' })).body.data.request.status, 'withdrawn');
            assert.equal(code(await me(`/api/users/me/after-sales/${exchange.body.data.request.id}/withdraw`, { method: 'POST' })), 'invalid_transition');

            const claim = items => {
                const form = new FormData();
                form.set('kind', 'warranty');
                form.set('reason', 'defective');
                form.set('items', JSON.stringify(items));
                return form;
            };
            const old = await order({ fulfillment: 'delivered', deliveredDaysAgo: 200 });
            const noPhoto = claim([{ slug: 'tank-cover', quantity: 1 }]);
            assert.equal((await ask(old, noPhoto)).status, 400, 'warranty claims need a photo');
            const uncovered = claim([{ slug: 'fairing-panel', quantity: 1 }]);
            uncovered.append('photos', new Blob([await pngBytes()], { type: 'image/png' }), 'p.png');
            assert.equal(code(await ask(old, uncovered)), 'warranty_not_covered');
            const covered = claim([{ slug: 'tank-cover', quantity: 1 }]);
            covered.append('photos', new Blob([await pngBytes()], { type: 'image/png' }), 'p.png');
            const created = await ask(old, covered);
            assert.equal(created.status, 201);
            const id = created.body.data.request.id;
            await decide(id, { decision: 'approve' });
            assert.equal(code(await owner(`/api/owner/after-sales/${id}/receive`, { method: 'POST', body: { restock: true } })), 'not_restockable');
            const expired = await order({ fulfillment: 'delivered', deliveredDaysAgo: 400 });
            const late2 = claim([{ slug: 'tank-cover', quantity: 1 }]);
            late2.append('photos', new Blob([await pngBytes()], { type: 'image/png' }), 'p.png');
            assert.equal(code(await ask(expired, late2)), 'warranty_not_covered');
        });

        await t.test('the owner rejects with a note and filters the queue', async () => {
            await AuthRateLimit.deleteMany({});
            const delivered = await order({ fulfillment: 'delivered' });
            const id = (await ask(delivered, { kind: 'return', reason: 'changed_mind' })).body.data.request.id;
            const rejected = await decide(id, { decision: 'reject', note: 'Fitted parts cannot be returned.' });
            assert.deepEqual([rejected.body.data.request.status, rejected.body.data.request.resolutionNote], ['rejected', 'Fitted parts cannot be returned.']);
            assert.equal((await ask(delivered, { kind: 'return', reason: 'damaged' })).status, 201, 'a closed request frees the order');

            await assertOwnerGuards(ctx, '/api/owner/after-sales');
            const all = (await owner('/api/owner/after-sales')).body.data.requests;
            assert.ok(all.length >= 6);
            assert.ok((await owner('/api/owner/after-sales?kind=warranty')).body.data.requests.every(item => item.kind === 'warranty'));
            assert.deepEqual((await owner('/api/owner/after-sales?status=rejected')).body.data.requests.map(item => item.id), [id]);
            for (const query of ['?kind=refund', '?status=done', '?limit=0', '?other=1']) {
                assert.equal((await owner(`/api/owner/after-sales${query}`)).status, 400, query);
            }
            const paged = await owner('/api/owner/after-sales?limit=2');
            assert.ok(paged.body.data.nextCursor);
            assert.equal((await owner(`/api/owner/after-sales?limit=2&cursor=${paged.body.data.nextCursor}`)).status, 200);
            assert.equal((await me('/api/users/me/after-sales')).body.data.requests.length, all.length);
            assert.equal((await owner(`/api/owner/after-sales/${newId()}`)).status, 404);
            assert.equal((await owner('/api/owner/after-sales/bad')).status, 400);
        });

        await t.test('refunds are capped at the amount paid and can fail', async () => {
            await AuthRateLimit.deleteMany({});
            const paid = await order();
            const path = '/api/owner/refunds';
            const refund = body => owner(path, { method: 'POST', body: { sourceType: 'order', sourceId: paid, method: 'bank_transfer', status: 'pending', ...body } });
            await assertOwnerGuards(ctx, path, { method: 'POST', body: {} });
            for (const body of [{ amountPaise: 0 }, { amountPaise: 1.5 }, { amountPaise: 10, method: 'cash' }, { amountPaise: 10, status: 'failed' },
                { amountPaise: 10, requestId: returned.id }, { amountPaise: 10, sourceType: 'invoice' }, { amountPaise: 10, extra: true }]) {
                assert.equal((await refund(body)).status, 400, JSON.stringify(body));
            }
            const first = (await refund({ amountPaise: 1000000 })).body.data.refund;
            assert.equal(code(await refund({ amountPaise: 305001 })), 'refund_exceeds_paid');
            const results = await Promise.all([refund({ amountPaise: 305000 }), refund({ amountPaise: 305000 })]);
            assert.deepEqual(results.map(result => result.status).sort(), [201, 409], 'concurrent refunds cannot overshoot');

            await assertOwnerGuards(ctx, `${path}/${first.id}`, { method: 'PATCH', body: { status: 'failed' } });
            const failed = await owner(`${path}/${first.id}`, { method: 'PATCH', body: { status: 'failed', note: 'Bank rejected the transfer.' } });
            assert.equal(failed.body.data.refund.status, 'failed');
            assert.equal(code(await owner(`${path}/${first.id}`, { method: 'PATCH', body: { status: 'processed' } })), 'refund_settled');
            assert.equal((await refund({ amountPaise: 1000000 })).status, 201, 'a failed refund frees its amount');
            assert.equal((await Order.findById(paid).lean()).refundedPaise, 1305000);
            assert.equal((await owner(`${path}/${newId()}`, { method: 'PATCH', body: { status: 'failed' } })).status, 404);
            assert.equal(code(await owner(path, { method: 'POST', body: { sourceType: 'order', sourceId: await order({ status: 'canceled' }), amountPaise: 1, method: 'razorpay', status: 'pending' } })), 'not_refundable');

            const list = await owner(`${path}?sourceType=order&sourceId=${paid}`);
            assert.equal(list.body.data.refunds.length, 3);
            assert.equal((await owner(`${path}?sourceId=${paid}`)).status, 400, 'sourceId needs sourceType');
            assert.ok((await owner(`${path}?status=failed`)).body.data.refunds.every(item => item.status === 'failed'));
            const mine = await me('/api/users/me/refunds');
            assert.equal(mine.status, 200);
            assert.ok(mine.body.data.refunds.every(item => !('note' in item)));
            await assertCustomerGuards(ctx, '/api/users/me/refunds');
        });

        await t.test('custom order refunds are capped at the paid stages', async () => {
            await AuthRateLimit.deleteMany({});
            const stage = (state, amountPaise) => ({ amountPaise, state, paidAt: state === 'paid' ? new Date() : null });
            const customOrder = await CustomOrder.create({
                user: customer._id, enquiry: new mongoose.Types.ObjectId(), quote: new mongoose.Types.ObjectId(),
                bike: { modelName: 'Ducati Panigale V4', year: 2025 }, part: 'Seat cowl', finish: 'gloss', specs: 'Gloss.',
                pricePaise: 2000000, leadTime: { minDays: 10, maxDays: 20 }, deliveryAddress: {}, status: 'canceled',
                payments: { advance: stage('paid', 800000), balance: stage('unpaid', 1200000) }
            });
            const refund = amountPaise => owner('/api/owner/refunds', { method: 'POST', body: {
                sourceType: 'custom_order', sourceId: String(customOrder._id), amountPaise, method: 'razorpay', status: 'processed'
            } });
            assert.equal(code(await refund(800001)), 'refund_exceeds_paid');
            assert.equal((await refund(800000)).status, 201);
            assert.equal(await Refund.countDocuments({ sourceType: 'custom_order' }), 1);
            assert.equal((await owner('/api/owner/refunds', { method: 'POST', body: {
                sourceType: 'custom_order', sourceId: String(customOrder._id), requestId: returned.id, amountPaise: 1, method: 'razorpay', status: 'pending'
            } })).status, 400, 'custom order refunds cite no request');
        });

        await t.test('state changes queued their emails', async () => {
            const events = await Notification.distinct('event');
            for (const event of ['after_sales.requested', 'after_sales.approved', 'after_sales.rejected', 'refund.failed']) assert.ok(events.includes(event), `${event} was queued`);
            const failed = await Notification.find({ event: 'refund.failed', channel: 'email' }).lean();
            assert.deepEqual(failed.map(row => row.recipient.kind).sort(), ['customer', 'owner']);
            assert.equal(JSON.stringify(await Notification.find().lean()).includes('@'), false, 'the outbox stores no addresses');
        });

        await t.test('logs carry no names, notes or references', () => {
            assertLogsClean(ctx.logged, ['After Sales Rider', 'Bought the wrong size.', 'rfnd_test_1', 'Bank rejected the transfer.']);
        });
    });
});
