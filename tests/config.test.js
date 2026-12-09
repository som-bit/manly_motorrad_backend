import test from 'node:test';
import assert from 'node:assert/strict';
import { config, parseConfig, startupConfig } from '../src/config.js';

async function withEnv(values, work) {
    const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
    try {
        for (const [key, value] of Object.entries(values)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        return await work();
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

test('parseConfig derives typed, frozen settings and ignores unknown keys', () => {
    const settings = parseConfig({
        NODE_ENV: 'production', PORT: '8004', STOREFRONT_ORIGINS: ' https://a.example , ,https://b.example',
        MONGODB_DB_NAME: '  shop  ', ENABLE_SWAGGER: '1', MANLY_DEBUG: '1', UNRELATED: 'x'
    });
    assert.equal(settings.production, true);
    assert.equal(settings.port, 8004);
    assert.deepEqual(settings.storefrontOrigins, ['https://a.example', 'https://b.example']);
    assert.equal(settings.mongo.dbName, 'shop');
    assert.equal(settings.swagger, false, 'Swagger is never on in production');
    assert.deepEqual(settings.log, { debug: false, pretty: false });
    assert.equal('UNRELATED' in settings, false);
    assert.ok(Object.isFrozen(settings) && Object.isFrozen(settings.mail.smtp));
    assert.throws(() => { settings.checkout.priceMode = 'x'; }, TypeError);
});

test('parseConfig defaults the port and keeps feature values raw', () => {
    const settings = parseConfig({ CHECKOUT_RESERVATION_MINUTES: 'abc', MONGODB_DB_NAME: '   ' });
    assert.equal(settings.port, 8000);
    assert.equal(settings.checkout.reservationMinutes, 'abc');
    assert.equal(settings.mongo.dbName, undefined);
    assert.deepEqual(settings.storefrontOrigins, []);
});

test('config() follows process.env changes and reuses the parse otherwise', async () => {
    await withEnv({ CHECKOUT_PRICE_MODE: 'final_inr' }, () => {
        const first = config();
        assert.equal(first.checkout.priceMode, 'final_inr');
        assert.equal(config(), first);
        process.env.CHECKOUT_PRICE_MODE = 'other';
        assert.equal(config().checkout.priceMode, 'other');
    });
});

test('startupConfig rejects a bad port and non-HTTPS production origins with the boot messages', async () => {
    for (const PORT of ['abc', '0', '70000', '80.5']) {
        await withEnv({ PORT, NODE_ENV: 'test' }, () =>
            assert.throws(() => startupConfig(), { message: 'PORT must be a valid TCP port' }));
    }
    const originMessage = { message: 'STOREFRONT_ORIGINS must contain exact HTTPS origins in production' };
    for (const STOREFRONT_ORIGINS of [undefined, 'http://shop.example', 'https://shop.example/', 'not a url']) {
        await withEnv({ PORT: '8004', NODE_ENV: 'production', STOREFRONT_ORIGINS }, () =>
            assert.throws(() => startupConfig(), originMessage));
    }
    await withEnv({ PORT: '8004', NODE_ENV: 'production', STOREFRONT_ORIGINS: 'https://shop.example' }, () =>
        assert.equal(startupConfig().port, 8004));
    await withEnv({ PORT: undefined, NODE_ENV: 'test', STOREFRONT_ORIGINS: undefined }, () =>
        assert.equal(startupConfig().port, 8000));
});
