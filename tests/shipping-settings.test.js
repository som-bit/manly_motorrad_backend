import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Categories } from '../src/models/categories.model.js';
import { Product } from '../src/models/product.models.js';
import { assertLogsClean, assertOwnerGuards, withApi } from './helpers/harness.js';

const unset = { CHECKOUT_SERVICEABLE_PINCODES: '', CHECKOUT_FLAT_SHIPPING_PAISE: '', CHECKOUT_PRICE_MODE: '' };
const nothing = { priceMode: null, flatShippingPaise: null, serviceablePincodes: null };

test('owner shipping settings', async t => {
    await withApi('shipping_settings_test', { env: unset }, async ctx => {
        const { request, ownerCookie } = ctx;
        const category = await Categories.create({ name: 'Shipping fixtures' });
        await Product.create({
            name: 'tank-cover', slug: 'tank-cover', category: category._id, price: 1000, stock: 5, publicationState: 'published',
            publicCatalog: { name: 'tank-cover', category: category._id, availability: 'in_stock', price: { amount: 1000, currency: 'INR' } }
        });
        const added = await request('/api/cart/tank-cover', { method: 'PUT', body: { quantity: 1 } });
        const guest = added.headers.getSetCookie()[0].split(';')[0];
        const quote = async () => (await request('/api/cart/quote', { method: 'POST', body: { pincode: '560038' }, cookie: guest })).body.data;
        const check = async pincode => (await request(`/api/checkout/serviceability?pincode=${pincode}`)).body.data;
        const read = async () => (await request('/api/owner/settings', { cookie: ownerCookie })).body.data.settings.shipping;
        const save = (shipping, headers) => request('/api/owner/settings', { method: 'PATCH', body: { shipping }, cookie: ownerCookie, headers });

        await t.test('unconfigured shipping reads as null and blocks quotes', async () => {
            await assertOwnerGuards(ctx, '/api/owner/settings', { method: 'PATCH', body: { shipping: { flatShippingPaise: 0 } } });
            assert.deepEqual(await read(), nothing);
            assert.equal((await quote()).reason, 'shipping_not_configured');
            assert.equal((await check('560038')).reason, 'shipping_not_configured');
        });

        await t.test('invalid values are rejected and change nothing', async () => {
            for (const shipping of [null, [], { priceMode: 'FINAL_INR' }, { priceMode: 'final_inr ' }, { flatShippingPaise: -1 },
                { flatShippingPaise: 1.5 }, { flatShippingPaise: '5000' }, { flatShippingPaise: 10000001 },
                { serviceablePincodes: [] }, { serviceablePincodes: ['012345'] }, { serviceablePincodes: ['56001'] },
                { serviceablePincodes: [560038] }, { serviceablePincodes: '560038' }, { serviceablePincodes: Array(1001).fill('560038') },
                { carrier: 'x' }]) {
                assert.equal((await save(shipping)).status, 400, JSON.stringify(shipping).slice(0, 60));
            }
            assert.deepEqual(await read(), nothing);
        });

        await t.test('saved settings apply to quotes without a restart', async () => {
            const requestId = randomUUID();
            const saved = await save({ flatShippingPaise: 7500, serviceablePincodes: ['560038', '560001', '560038'] }, { 'X-Request-Id': requestId });
            assert.equal(saved.status, 200);
            assert.equal(saved.headers.get('x-request-id'), requestId);
            assert.deepEqual(saved.body.data.settings.shipping, { priceMode: null, flatShippingPaise: 7500, serviceablePincodes: ['560038', '560001'] });
            assert.equal((await quote()).reason, 'pricing_not_configured');
            assert.equal((await save({ priceMode: 'final_inr' })).status, 200);
            const priced = await quote();
            assert.deepEqual([priced.status, priced.shippingPaise, priced.totalPaise], ['quoted', 7500, 107500]);
            assert.equal((await check('560001')).shippingPaise, 7500);
            assert.equal((await check('110001')).reason, 'destination_not_serviceable');
            await save({ serviceablePincodes: 'ALL_INDIA', flatShippingPaise: 0 });
            assert.deepEqual(await check('110001'), { pincode: '110001', serviceable: true, reason: null, shippingPaise: 0 });
        });

        await t.test('a saved value overrides the environment, and null removes it', async () => {
            process.env.CHECKOUT_FLAT_SHIPPING_PAISE = '9900';
            assert.equal((await read()).flatShippingPaise, 0);
            await save({ flatShippingPaise: null });
            assert.equal((await read()).flatShippingPaise, 9900);
            assert.equal((await quote()).shippingPaise, 9900);
        });

        await t.test('public settings and logs do not carry shipping settings', async () => {
            assert.equal('shipping' in (await request('/api/store-settings')).body.data, false);
            assertLogsClean(ctx.logged, ['560038', '560001', '110001']);
        });
    });
});
