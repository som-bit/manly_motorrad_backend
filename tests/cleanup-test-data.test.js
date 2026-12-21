import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Counter } from '../src/models/counter.model.js';
import { withApi } from './helpers/harness.js';

const oid = () => new mongoose.Types.ObjectId();
const collection = name => mongoose.connection.collection(name);

test('cleanup-test-data finds only test records, lists dependents and deletes on --apply', async () => {
    const { cleanupTestData } = await import('../scripts/cleanup-test-data.js');
    await withApi('cleanup_test_data_test', {}, async () => {
        const user = oid();
        const [testOrder, trackedOrder, realOrder] = [oid(), oid(), oid()];
        await collection('orders').insertMany([
            { _id: testOrder, user, fulfillment: { status: 'shipped', carrier: 'Test courier' } },
            { _id: trackedOrder, user, fulfillment: { status: 'shipped', trackingNumber: 'TEST123456' } },
            { _id: realOrder, user, fulfillment: { status: 'shipped', carrier: 'Blue Dart', trackingNumber: 'BD998877' } }
        ]);
        const invoice = (source, sequence) => ({ _id: oid(), number: `X/${sequence}`, financialYear: '2026-27', sequence, sourceType: 'order', source, user });
        await collection('invoices').insertMany([invoice(realOrder, 1), invoice(testOrder, 2), invoice(trackedOrder, 3)]);
        await Counter.create({ _id: 'invoice:2026-27', seq: 3 });
        const afterSales = oid();
        await collection('aftersalesrequests').insertOne({ _id: afterSales, order: testOrder, user, kind: 'return', status: 'requested' });
        await collection('aftersalesphotos').insertOne({ _id: oid(), request: afterSales, user });
        await collection('refunds').insertOne({ _id: oid(), sourceType: 'order', source: testOrder, user, amountPaise: 100, request: afterSales });
        await collection('reviews').insertMany([
            { _id: oid(), product: oid(), user, comment: 'Just a TEST review' },
            { _id: oid(), product: oid(), user, comment: 'Won the contest, attest to quality' },
            { _id: oid(), product: oid(), user, comment: 'Claude smoke check' }
        ]);
        await collection('enquiries').insertMany([{ _id: oid(), user, notes: 'ZZTEST123 enquiry' }, { _id: oid(), user, notes: 'Real carbon tank cover' }]);

        const lines = [];
        const dry = await cleanupTestData({ report: line => lines.push(line) });
        assert.equal(dry.applied, false);
        assert.deepEqual(dry.counts, { review: 2, enquiry: 1, enquiryPhoto: 0, afterSales: 1, afterSalesPhoto: 1, refund: 1, invoice: 2, order: 2, customOrder: 0 });
        assert.ok(lines.some(line => line.includes(`order  ${testOrder}`) && line.includes('field=fulfillment.carrier')));
        assert.ok(lines.every(line => !/Just a TEST|Claude smoke check|ZZTEST123 enquiry/.test(line)), 'customer text is never printed');
        assert.equal(await collection('orders').countDocuments(), 3, 'a dry run deletes nothing');

        const applied = await cleanupTestData({ apply: true, report: line => lines.push(line) });
        assert.equal(applied.applied, true);
        assert.deepEqual((await collection('orders').find().toArray()).map(row => String(row._id)), [String(realOrder)]);
        assert.equal(await collection('invoices').countDocuments(), 1);
        assert.equal(await collection('aftersalesrequests').countDocuments(), 0);
        assert.equal(await collection('refunds').countDocuments(), 0);
        assert.deepEqual((await collection('reviews').find().toArray()).map(row => row.comment), ['Won the contest, attest to quality']);
        assert.equal(await collection('enquiries').countDocuments(), 1);
        assert.equal((await Counter.findById('invoice:2026-27').lean()).seq, 1, 'the counter returns to the last real invoice');

        const again = await cleanupTestData({ apply: true });
        assert.equal(Object.values(again.counts).reduce((sum, count) => sum + count, 0), 0, 'a second run finds nothing');
    });
});

test('cleanup-test-data leaves the invoice counter alone when a real invoice came later', async () => {
    const { cleanupTestData } = await import('../scripts/cleanup-test-data.js');
    await withApi('cleanup_counter_test', {}, async () => {
        const user = oid();
        const [testOrder, realOrder] = [oid(), oid()];
        await collection('orders').insertMany([
            { _id: testOrder, user, fulfillment: { carrier: 'Test courier' } }, { _id: realOrder, user, fulfillment: { carrier: 'DTDC' } }
        ]);
        await collection('invoices').insertMany([
            { _id: oid(), number: 'X/1', financialYear: '2026-27', sequence: 1, sourceType: 'order', source: testOrder, user },
            { _id: oid(), number: 'X/2', financialYear: '2026-27', sequence: 2, sourceType: 'order', source: realOrder, user }
        ]);
        await Counter.create({ _id: 'invoice:2026-27', seq: 2 });
        const lines = [];
        await cleanupTestData({ apply: true, report: line => lines.push(line) });
        assert.equal((await Counter.findById('invoice:2026-27').lean()).seq, 2);
        assert.ok(lines.some(line => line.includes('NOT reset')));
    });
});

test('cleanup-test-data skips orders that still reserve stock', async () => {
    const { cleanupTestData } = await import('../scripts/cleanup-test-data.js');
    await withApi('cleanup_reserved_test', {}, async () => {
        const user = oid();
        const [held, settled] = [oid(), oid()];
        await collection('orders').insertMany([
            { _id: held, user, status: 'pending_payment', reservationState: 'reserved', fulfillment: { carrier: 'Test courier' } },
            { _id: settled, user, status: 'paid', reservationState: 'consumed', fulfillment: { carrier: 'Test courier' } }
        ]);
        const lines = [];
        const result = await cleanupTestData({ apply: true, report: line => lines.push(line) });
        assert.deepEqual(result.heldOrders, [String(held)]);
        assert.ok(lines.some(line => line.startsWith('skip') && line.includes(String(held))));
        assert.deepEqual((await collection('orders').find().toArray()).map(row => String(row._id)), [String(held)], 'only the settled order went');
    });
});

test('cleanup-test-data deletes an enquiry and its custom order together, whichever matched', async () => {
    const { cleanupTestData } = await import('../scripts/cleanup-test-data.js');
    await withApi('cleanup_enquiry_pair_test', {}, async () => {
        const user = oid();
        const [byEnquiry, byOrder, real] = [oid(), oid(), oid()];
        await collection('enquiries').insertMany([
            { _id: byEnquiry, user, notes: 'ZZTEST one', status: 'accepted' },
            { _id: byOrder, user, notes: 'looks normal', status: 'accepted' },
            { _id: real, user, notes: 'looks normal', status: 'accepted' }
        ]);
        const [orderOfFirst, orderOfSecond, orderOfReal] = [oid(), oid(), oid()];
        await collection('customorders').insertMany([
            { _id: orderOfFirst, user, enquiry: byEnquiry, part: 'Tank' },
            { _id: orderOfSecond, user, enquiry: byOrder, part: 'Test part' },
            { _id: orderOfReal, user, enquiry: real, part: 'Fairing' }
        ]);
        await collection('invoices').insertOne({ _id: oid(), number: 'X/9', financialYear: '2026-27', sequence: 9, sourceType: 'custom_order', source: orderOfFirst, user });
        await collection('refunds').insertOne({ _id: oid(), sourceType: 'custom_order', source: orderOfSecond, user, amountPaise: 100 });
        await cleanupTestData({ apply: true });
        assert.deepEqual((await collection('enquiries').find().toArray()).map(row => String(row._id)), [String(real)]);
        assert.deepEqual((await collection('customorders').find().toArray()).map(row => String(row._id)), [String(orderOfReal)]);
        assert.equal(await collection('invoices').countDocuments(), 0);
        assert.equal(await collection('refunds').countDocuments(), 0);
    });
});

test('cleanup-test-data recomputes coupon use counts for deleted orders', async () => {
    const { cleanupTestData } = await import('../scripts/cleanup-test-data.js');
    await withApi('cleanup_coupon_test', {}, async () => {
        const user = oid();
        await collection('coupons').insertOne({ _id: oid(), code: 'SAVE10', kind: 'percent', value: 10, usedCount: 3, active: true });
        await collection('orders').insertMany([
            { _id: oid(), user, status: 'paid', reservationState: 'consumed', coupon: { code: 'SAVE10' }, fulfillment: { carrier: 'Test courier' } },
            { _id: oid(), user, status: 'paid', reservationState: 'consumed', coupon: { code: 'SAVE10' }, fulfillment: { carrier: 'DTDC' } },
            { _id: oid(), user, status: 'canceled', reservationState: 'released', coupon: { code: 'SAVE10' }, fulfillment: { carrier: 'DTDC' } }
        ]);
        const lines = [];
        await cleanupTestData({ report: line => lines.push(line) });
        assert.ok(lines.some(line => line.includes('SAVE10')), 'the dry run names the coupons it will recompute');
        assert.equal((await collection('coupons').findOne({ code: 'SAVE10' })).usedCount, 3, 'a dry run changes nothing');
        await cleanupTestData({ apply: true });
        assert.equal((await collection('coupons').findOne({ code: 'SAVE10' })).usedCount, 1, 'one real active use remains; the canceled order gave its use back');
    });
});
