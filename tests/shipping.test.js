import test from 'node:test';
import assert from 'node:assert/strict';
import { serviceability, shippingRules, shipsTo } from '../src/services/shipping/providers/static-pincode.provider.js';

function withShipping(pincodes, paise, run) {
    const saved = { pins: process.env.CHECKOUT_SERVICEABLE_PINCODES, paise: process.env.CHECKOUT_FLAT_SHIPPING_PAISE };
    const set = (key, value) => (value === undefined ? delete process.env[key] : (process.env[key] = value));
    try {
        set('CHECKOUT_SERVICEABLE_PINCODES', pincodes);
        set('CHECKOUT_FLAT_SHIPPING_PAISE', paise);
        return run();
    } finally {
        set('CHECKOUT_SERVICEABLE_PINCODES', saved.pins);
        set('CHECKOUT_FLAT_SHIPPING_PAISE', saved.paise);
    }
}

test('a PIN list ships only to its PINs, at the flat rate', () => withShipping('560001, 560002', '9900', () => {
    assert.deepEqual(serviceability('560002'), { serviceable: true, reason: null, shippingPaise: 9900 });
    assert.deepEqual(serviceability('110001'), { serviceable: false, reason: 'destination_not_serviceable', shippingPaise: null });
    assert.equal(shipsTo(shippingRules(), '560001'), true);
}));

test('ALL_INDIA ships to any valid Indian PIN and nothing else', () => withShipping('all_india', '0', () => {
    const rules = shippingRules();
    assert.equal(shipsTo(rules, '110001'), true);
    assert.equal(shipsTo(rules, '012345'), false);
    assert.equal(serviceability('110001').shippingPaise, 0);
}));

test('malformed settings mean shipping is not configured', () => {
    for (const [pins, paise] of [['5600', '100'], ['560001', '1.5'], ['560001', undefined], [undefined, '100']]) {
        withShipping(pins, paise, () => {
            assert.equal(shippingRules().valid, false, `${pins} / ${paise}`);
            assert.deepEqual(serviceability('560001'), { serviceable: false, reason: 'shipping_not_configured', shippingPaise: null });
        });
    }
});
