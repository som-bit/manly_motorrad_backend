import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { CustomOrder } from '../src/models/custom-order.model.js';
import { Invoice } from '../src/models/invoice.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { allocate, financialYear, formatRupees, gstStateCode, taxBreakdown } from '../src/services/invoices/gst.js';
import { assertCustomerGuards, assertLogsClean, assertOwnerGuards, code, newId, password, withApi } from './helpers/harness.js';

test('GST helpers split, allocate and format exactly', () => {
    assert.deepEqual(taxBreakdown(118000, 18, true), { taxablePaise: 100000, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0 });
    assert.deepEqual(taxBreakdown(118001, 18, true), { taxablePaise: 100001, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0 });
    assert.deepEqual(taxBreakdown(11801, 18, false), { taxablePaise: 10001, cgstPaise: 0, sgstPaise: 0, igstPaise: 1800 });
    assert.deepEqual(taxBreakdown(5000, null, true), { taxablePaise: 5000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });
    assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
    assert.deepEqual(allocate(0, [5, 5]), [0, 0]);
    assert.equal(allocate(999, [700, 200, 100]).reduce((a, b) => a + b, 0), 999);
    assert.equal(formatRupees(123456789), '12,34,567.89');
    assert.equal(formatRupees(5), '0.05');
    assert.equal(financialYear(new Date('2026-03-31T18:30:00Z')), '2026-27', 'IST is already 1 April');
    assert.equal(financialYear(new Date('2026-03-31T18:00:00+05:30')), '2025-26');
    assert.equal(gstStateCode(' karnataka '), '29');
    assert.equal(gstStateCode('NCT of Delhi'), '07');
    assert.equal(gstStateCode('Atlantis'), null);
});

test('invoices: numbering, GST breakdown, PDFs and packing slips', async t => {
    await withApi('invoices_test', { replSet: true }, async ctx => {
        const { request, ownerCookie, customerCookie, customer } = ctx;
        const owner = (path, options = {}) => request(path, { cookie: ownerCookie, ...options });
        const me = path => request(path, { cookie: customerCookie });
        const product = await Product.create({
            name: 'Tank cover', slug: 'tank-cover', category: new mongoose.Types.ObjectId(), price: 1, sku: 'MM-TC-1', publicationState: 'published',
            publicCatalog: { name: 'Tank cover', availability: 'in_stock', price: { amount: 1, currency: 'INR' } }
        });
        const address = state => ({
            recipientName: 'Invoice Rider', phone: '+919876543210', addressLine1: '12 Carbon Street', addressLine2: null, landmark: null,
            locality: 'Indiranagar', cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: state, pincode: '560038'
        });
        const paidOrder = async ({ state = 'Karnataka', status = 'paid', user = customer._id, discountPaise = 0 } = {}) => {
            const _id = new mongoose.Types.ObjectId();
            await Order.collection.insertOne({
                _id, checkoutVersion: 1, user, attemptKey: randomUUID(), addressId: newId(), deliveryAddress: address(state), currency: 'INR',
                items: [
                    { product: product._id, name: 'Tank cover', slug: 'tank-cover', quantity: 2, unitPricePaise: 1180000 },
                    { product: new mongoose.Types.ObjectId(), name: 'Bolt kit', slug: 'bolt-kit', quantity: 1, unitPricePaise: 118000 }
                ],
                subtotalPaise: 2478000, discountPaise, shippingPaise: 11800, totalPaise: 2478000 - discountPaise + 11800,
                ...(discountPaise && { coupon: { code: 'RIDE10', kind: 'fixed', value: discountPaise } }),
                status, reservationState: { paid: 'consumed', canceled: 'released' }[status] ?? 'reserved', createdAt: new Date(), updatedAt: new Date()
            });
            return String(_id);
        };
        const configure = body => owner('/api/owner/settings', { method: 'PATCH', body: { invoice: body } });

        await t.test('invoice settings are validated and stay owner-only', async () => {
            for (const invoice of [{ gstin: 'BAD' }, { stateCode: '99' }, { gstRatePercent: 17 }, { hsnCode: '12' }, { prefix: 'mm' },
                { addressLines: ['a', 'b', 'c', 'd', 'e', 'f'] }, { colour: 'red' }, { gstin: '29ABCDE1234F1Z5', stateCode: '27' }, 'x']) {
                assert.equal((await configure(invoice)).status, 400, JSON.stringify(invoice));
            }
            const saved = await configure({
                legalName: 'Manly Motorrad Composites', gstin: '29abcde1234f1z5', addressLines: ['7 Workshop Road', 'Bengaluru 560001'],
                hsnCode: '87141090', shippingSac: '996812', gstRatePercent: 18, terms: 'Goods once sold are covered by the warranty card.'
            });
            assert.equal(saved.status, 200);
            assert.equal(saved.body.data.settings.invoice.gstin, '29ABCDE1234F1Z5');
            assert.equal(saved.body.data.settings.invoice.prefix, 'MM');
            assert.equal(saved.body.data.settings.lowStockThreshold, 5);
        });

        let first;
        await t.test('an intra-state invoice splits CGST and SGST and allocates the discount', async () => {
            const id = await paidOrder({ discountPaise: 24780 });
            const path = `/api/users/me/orders/${id}/invoice`;
            await assertCustomerGuards(ctx, path);
            const requestId = randomUUID();
            const response = await request(path, { cookie: customerCookie, headers: { 'X-Request-Id': requestId } });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('x-request-id'), requestId);
            first = response.body.data.invoice;
            const year = financialYear(new Date());
            assert.equal(first.number, `MM/${year}/000001`);
            assert.deepEqual([first.intraState, first.placeOfSupply, first.seller.stateCode, first.buyer.stateName], [true, '29', '29', 'Karnataka']);
            assert.deepEqual(first.lines.map(line => [line.description, line.sku, line.hsnCode, line.quantity, line.discountPaise, line.amountPaise]), [
                ['Tank cover', 'MM-TC-1', '87141090', 2, 23600, 2336400],
                ['Bolt kit', null, '87141090', 1, 1180, 116820],
                ['Shipping and handling', null, '996812', 1, 0, 11800]
            ]);
            assert.ok(first.lines.every(line => line.igstPaise === 0 && line.cgstPaise > 0 && Math.abs(line.cgstPaise - line.sgstPaise) <= 1));
            const sum = key => first.lines.reduce((total, line) => total + line[key], 0);
            assert.equal(first.totals.totalPaise, 2465020);
            assert.equal(first.totals.discountPaise, 24780);
            assert.equal(first.totals.taxablePaise + first.totals.cgstPaise + first.totals.sgstPaise, first.totals.totalPaise);
            for (const key of ['taxablePaise', 'cgstPaise', 'sgstPaise']) assert.equal(first.totals[key], sum(key), key);
            assert.equal(first.couponCode, 'RIDE10');
            const again = await me(path);
            assert.equal(again.body.data.invoice.number, first.number, 'the invoice is issued once');
            assert.equal(await Invoice.countDocuments(), 1);
        });

        await t.test('an inter-state invoice uses IGST and the next number', async () => {
            const id = await paidOrder({ state: 'Maharashtra' });
            const invoice = (await me(`/api/users/me/orders/${id}/invoice`)).body.data.invoice;
            assert.ok(invoice.number.endsWith('/000002'));
            assert.equal(invoice.intraState, false);
            assert.ok(invoice.lines.every(line => line.cgstPaise === 0 && line.sgstPaise === 0 && line.igstPaise > 0));
        });

        await t.test('only paid orders of the signed-in customer get invoices', async () => {
            const unpaid = await paidOrder({ status: 'pending_payment' });
            const response = await me(`/api/users/me/orders/${unpaid}/invoice`);
            assert.equal(response.status, 409);
            assert.equal(code(response), 'invoice_unavailable');
            const otherUser = await User.create({ username: 'inv-other', fullname: 'Other Rider', email: 'inv-other@example.test', password });
            const theirs = await paidOrder({ user: otherUser._id });
            assert.equal((await me(`/api/users/me/orders/${theirs}/invoice`)).status, 404);
            assert.equal((await me(`/api/users/me/orders/${newId()}/invoice`)).status, 404);
            assert.equal((await me('/api/users/me/orders/bad/invoice')).status, 400);
            assert.equal((await me(`/api/users/me/orders/${theirs}/invoice?x=1`)).status, 400);
            assert.equal(await Invoice.countDocuments(), 2, 'nothing was issued for refused requests');
        });

        await t.test('concurrent requests for a new order issue exactly one number', async () => {
            const id = await paidOrder();
            const numbers = await Promise.all(Array.from({ length: 5 }, () => owner(`/api/owner/orders/${id}/invoice`)))
                .then(responses => responses.map(response => response.body.data.invoice.number));
            assert.equal(new Set(numbers).size, 1);
            assert.ok(numbers[0].endsWith('/000003'), numbers[0]);
            const sequences = (await Invoice.find().sort({ sequence: 1 }).lean()).map(invoice => invoice.sequence);
            assert.deepEqual(sequences, [1, 2, 3], 'no gaps');
        });

        await t.test('invoice PDFs download for the customer and the owner', async () => {
            const path = `/api/users/me/orders/${first.sourceId}/invoice/pdf`;
            await assertCustomerGuards(ctx, path);
            const response = await request(path, { cookie: customerCookie, raw: true });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('content-type'), 'application/pdf');
            assert.match(response.headers.get('content-disposition'), /^attachment; filename="invoice-MM-\d{4}-\d{2}-000001\.pdf"$/);
            const text = Buffer.from(await response.arrayBuffer()).toString('latin1');
            assert.ok(text.startsWith('%PDF-1.4'));
            assert.ok(text.trimEnd().endsWith('%%EOF'));
            for (const expected of ['TAX INVOICE', first.number, 'Manly Motorrad Composites', 'GSTIN: 29ABCDE1234F1Z5', 'CGST', 'Rs. 24,650.20', 'Coupon applied: RIDE10']) {
                assert.ok(text.includes(expected), expected);
            }
            const ownerPdf = await owner(`/api/owner/orders/${first.sourceId}/invoice/pdf`, { raw: true });
            assert.equal(ownerPdf.status, 200);
            await assertOwnerGuards(ctx, `/api/owner/orders/${first.sourceId}/invoice/pdf`);
        });

        await t.test('packing slips list items without prices', async () => {
            const path = `/api/owner/orders/${first.sourceId}/packing-slip`;
            await assertOwnerGuards(ctx, path);
            const response = await owner(path, { raw: true });
            assert.equal(response.status, 200);
            const text = Buffer.from(await response.arrayBuffer()).toString('latin1');
            for (const expected of ['PACKING SLIP', 'Tank cover', 'MM-TC-1', 'Total items: 3', '12 Carbon Street']) assert.ok(text.includes(expected), expected);
            assert.equal(text.includes('Rs.'), false, 'no prices on a packing slip');
            const canceled = await paidOrder({ status: 'canceled' });
            assert.equal(code(await owner(`/api/owner/orders/${canceled}/packing-slip`)), 'not_packable');
            assert.equal((await owner(`/api/owner/orders/${newId()}/packing-slip`)).status, 404);
        });

        await t.test('custom orders are invoiced once fully paid', async () => {
            const base = {
                user: customer._id, enquiry: new mongoose.Types.ObjectId(), quote: new mongoose.Types.ObjectId(),
                bike: { modelName: 'BMW S 1000 RR', year: 2024 }, part: 'Tank cover', finish: 'forged_gloss', specs: 'Forged.',
                pricePaise: 2000000, leadTime: { minDays: 20, maxDays: 30 }, deliveryAddress: address('Karnataka'), status: 'in_production'
            };
            const stage = (state, amountPaise = 1000000) => ({ amountPaise, state, paidAt: state === 'paid' ? new Date() : null });
            const partly = await CustomOrder.create({ ...base, payments: { advance: stage('paid'), balance: stage('unpaid') } });
            assert.equal(code(await me(`/api/users/me/custom-orders/${partly._id}/invoice`)), 'invoice_unavailable');
            const settled = await CustomOrder.create({ ...base, enquiry: new mongoose.Types.ObjectId(), payments: { advance: stage('paid'), balance: stage('paid') } });
            const invoice = (await me(`/api/users/me/custom-orders/${settled._id}/invoice`)).body.data.invoice;
            assert.equal(invoice.sourceType, 'custom_order');
            assert.equal(invoice.totals.totalPaise, 2000000);
            assert.match(invoice.lines[0].description, /^Custom Tank cover for BMW S 1000 RR 2024/);
            assert.equal((await owner(`/api/owner/custom-orders/${settled._id}/invoice`)).body.data.invoice.number, invoice.number);
            assert.equal((await owner(`/api/owner/custom-orders/${settled._id}/packing-slip`, { raw: true })).status, 200);
            assert.equal((await owner(`/api/owner/custom-orders/${settled._id}/invoice/pdf`, { raw: true })).status, 200);
            assert.equal((await me(`/api/users/me/custom-orders/${settled._id}/invoice/pdf`)).status, 200);
        });

        await t.test('the owner lists invoices by issue date', async () => {
            await assertOwnerGuards(ctx, '/api/owner/invoices');
            const all = await owner('/api/owner/invoices');
            assert.equal(all.body.data.invoices.length, 4);
            assert.ok(all.body.data.invoices[0].number.endsWith('/000004'), 'newest first');
            const future = new Date(Date.now() + 86_400_000).toISOString();
            assert.deepEqual((await owner(`/api/owner/invoices?from=${encodeURIComponent(future)}`)).body.data.invoices, []);
            const paged = await owner('/api/owner/invoices?limit=3');
            assert.equal((await owner(`/api/owner/invoices?limit=3&cursor=${paged.body.data.nextCursor}`)).body.data.invoices.length, 1);
            for (const query of ['?from=yesterday', `?from=${encodeURIComponent(future)}&to=${encodeURIComponent(new Date().toISOString())}`, '?limit=101']) {
                assert.equal((await owner(`/api/owner/invoices${query}`)).status, 400, query);
            }
        });

        await t.test('without a GST rate, invoices carry no tax breakdown', async () => {
            await configure({ gstRatePercent: null });
            const id = await paidOrder();
            const invoice = (await me(`/api/users/me/orders/${id}/invoice`)).body.data.invoice;
            assert.ok(invoice.lines.every(line => line.gstRatePercent === null && line.taxablePaise === line.amountPaise));
            const pdf = Buffer.from(await (await request(`/api/users/me/orders/${id}/invoice/pdf`, { cookie: customerCookie, raw: true })).arrayBuffer()).toString('latin1');
            assert.ok(pdf.includes('(INVOICE)') && !pdf.includes('TAX INVOICE'));
        });

        await t.test('logs carry no names, addresses or invoice numbers', () => {
            assertLogsClean(ctx.logged, ['Invoice Rider', '12 Carbon Street', first.number, '29ABCDE1234F1Z5']);
        });
    });
});
