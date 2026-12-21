import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { csvCell } from '../src/services/owner/reports.service.js';
import { istRange } from '../src/utils/ist-range.js';
import { assertOwnerGuards, newId, withApi } from './helpers/harness.js';

const oid = () => new mongoose.Types.ObjectId();
const collection = name => mongoose.connection.collection(name);
const order = (paidAt, totalPaise, extra = {}) => ({
    _id: oid(), user: oid(), checkoutVersion: 1, status: 'paid', paidAt: new Date(paidAt), createdAt: new Date(paidAt),
    subtotalPaise: totalPaise, shippingPaise: 0, discountPaise: 0, totalPaise, fulfillment: { status: 'delivered' }, items: [], ...extra
});

test('istRange turns India calendar days into a half-open UTC interval', () => {
    const range = istRange({ from: '2026-04-01', to: '2026-04-30' });
    assert.equal(range.from.toISOString(), '2026-03-31T18:30:00.000Z');
    assert.equal(range.to.toISOString(), '2026-04-30T18:30:00.000Z');
    const fallback = istRange({}, new Date('2026-04-30T20:00:00Z'));
    assert.deepEqual([fallback.fromDate, fallback.toDate], ['2026-04-02', '2026-05-01'], 'after 18:30 UTC it is already tomorrow in India');
    for (const bad of [{ from: '2026-4-1' }, { from: '2026-02-30' }, { from: '2026-05-01', to: '2026-04-01' }, { from: '2024-01-01', to: '2026-01-01' }]) {
        assert.throws(() => istRange(bad), { statusCode: 400 });
    }
});

test('csvCell quotes separators and defuses spreadsheet formulas', () => {
    assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    for (const cell of ['+1', '-1', '@sum', '\tx']) assert.ok(csvCell(cell).startsWith("'") || csvCell(cell).startsWith('"\''), cell);
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(1250), '1250');
});

test('owner reports: sales summary, top products and orders CSV in India time', async t => {
    await withApi('owner_reports_test', {}, async ctx => {
        const { request, ownerCookie, customerCookie } = ctx;
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const [tank, mirror] = [oid(), oid()];
        const line = (product, name, quantity, unitPricePaise) => ({ product, name, slug: name.toLowerCase().replace(' ', '-'), quantity, unitPricePaise });
        await collection('orders').insertMany([
            order('2026-04-01T18:30:00Z', 100000, { items: [line(tank, 'Tank Cover', 2, 50000)] }),
            order('2026-04-01T18:29:59Z', 888888, { items: [line(mirror, 'Mirror', 8, 111111)] }),
            order('2026-04-15T10:00:00Z', 250000, { discountPaise: 25000, coupon: { code: '=SAVE', kind: 'fixed', value: 25000 },
                items: [line(tank, 'Tank Cover', 1, 50000), line(mirror, 'Mirror', 2, 100000)], refundedPaise: 50000 }),
            order('2026-04-30T18:29:59Z', 40000, { items: [line(mirror, 'Mirror', 1, 40000)] }),
            order('2026-04-30T18:30:00Z', 999999, { items: [line(mirror, 'Mirror', 9, 111111)] }),
            order('2026-04-10T10:00:00Z', 777777, { status: 'canceled', items: [line(mirror, 'Mirror', 5, 1)] }),
            { _id: oid(), user: oid(), status: 'paid', paidAt: new Date('2026-04-12T10:00:00Z'), totalPaise: 555555 }
        ]);
        await collection('refunds').insertMany([
            { _id: oid(), sourceType: 'order', source: oid(), status: 'processed', amountPaise: 50000, processedAt: new Date('2026-04-16T10:00:00Z') },
            { _id: oid(), sourceType: 'order', source: oid(), status: 'pending', amountPaise: 7000, processedAt: null },
            { _id: oid(), sourceType: 'custom_order', source: oid(), status: 'processed', amountPaise: 9000, processedAt: new Date('2026-04-16T10:00:00Z') }
        ]);
        const query = '?from=2026-04-02&to=2026-04-30';

        await t.test('sales summary counts paid orders by IST day with refunds beside revenue', async () => {
            const requestId = randomUUID();
            const response = await owner(`/api/owner/reports/sales-summary${query}`, { headers: { 'X-Request-Id': requestId } });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('x-request-id'), requestId);
            assert.deepEqual(response.body.data, {
                range: { from: '2026-04-02', to: '2026-04-30', timeZone: 'Asia/Kolkata' }, currency: 'INR',
                orders: 3, revenuePaise: 390000, averageOrderValuePaise: 130000, couponDiscountPaise: 25000, couponOrders: 1,
                refunds: 1, refundedPaise: 50000, netRevenuePaise: 340000,
                daily: [{ date: '2026-04-02', orders: 1, revenuePaise: 100000 }, { date: '2026-04-15', orders: 1, revenuePaise: 250000 },
                    { date: '2026-04-30', orders: 1, revenuePaise: 40000 }]
            });
        });
        await t.test('an order canceled after payment keeps its revenue and its refund shows once, beside it', async () => {
            // Voiding a paid order sets canceledAfterPaymentAt and leaves status paid; the refund is a separate row.
            const voided = order('2026-06-10T10:00:00Z', 80000, { canceledAfterPaymentAt: new Date('2026-06-11T10:00:00Z'), refundedPaise: 80000 });
            await collection('orders').insertOne(voided);
            await collection('refunds').insertOne({ _id: oid(), sourceType: 'order', source: voided._id, status: 'processed', amountPaise: 80000,
                processedAt: new Date('2026-06-11T11:00:00Z') });
            const { data } = (await owner('/api/owner/reports/sales-summary?from=2026-06-01&to=2026-06-30')).body;
            assert.deepEqual([data.orders, data.revenuePaise, data.refundedPaise, data.netRevenuePaise], [1, 80000, 80000, 0]);
        });
        await t.test('an empty range reports zeros, and the default range works', async () => {
            const empty = await owner('/api/owner/reports/sales-summary?from=2020-01-01&to=2020-01-31');
            assert.equal(empty.body.data.orders, 0);
            assert.equal(empty.body.data.averageOrderValuePaise, 0);
            assert.deepEqual(empty.body.data.daily, []);
            assert.equal((await owner('/api/owner/reports/sales-summary')).status, 200);
        });
        await t.test('top products rank by line revenue', async () => {
            const response = await owner(`/api/owner/reports/top-products${query}`);
            assert.deepEqual(response.body.data.products.map(({ name, units, revenuePaise }) => [name, units, revenuePaise]),
                [['Mirror', 3, 240000], ['Tank Cover', 3, 150000]]);
            assert.equal((await owner(`/api/owner/reports/top-products${query}&limit=1`)).body.data.products.length, 1);
        });
        await t.test('orders export as CSV in rupees and India time with formulas defused', async () => {
            const response = await owner(`/api/owner/reports/orders.csv${query}`);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.match(response.headers.get('content-disposition'), /orders-2026-04-02_to_2026-04-30\.csv/);
            const rows = response.body.trim().split('\r\n');
            assert.equal(rows[0], 'order_id,created_at_ist,paid_at_ist,payment_status,fulfillment_status,items,units,subtotal_inr,shipping_inr,discount_inr,coupon_code,total_inr,refunded_inr');
            assert.equal(rows.length, 1 + 4, 'three paid orders and one canceled order are in range; none outside it');
            assert.ok(rows.some(row => row.includes("2026-04-15 15:30:00,2026-04-15 15:30:00,paid,delivered,2,3,2500.00,0.00,250.00,'=SAVE,2500.00,500.00")));
            assert.ok(rows.every(row => !row.includes('9999.99') && !row.includes('8888.88')), 'orders either side of the range are left out');
        });
        await t.test('guards and validation', async () => {
            for (const path of ['sales-summary', 'top-products', 'orders.csv']) await assertOwnerGuards(ctx, `/api/owner/reports/${path}`);
            assert.equal((await request('/api/owner/reports/sales-summary', { cookie: customerCookie })).status, 403);
            for (const bad of ['?from=nope', '?to=2026-13-01', '?from=2026-05-01&to=2026-04-01', '?extra=1', '?from=2020-01-01&to=2026-01-01',
                `?from=${newId()}`]) {
                assert.equal((await owner(`/api/owner/reports/sales-summary${bad}`)).status, 400, bad);
            }
            for (const bad of ['?limit=0', '?limit=51', '?limit=x']) assert.equal((await owner(`/api/owner/reports/top-products${bad}`)).status, 400, bad);
        });
    });
});
