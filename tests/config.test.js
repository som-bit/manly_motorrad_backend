import test from 'node:test';
import assert from 'node:assert/strict';
import { config, parseConfig, startupConfig } from '../src/config.js';

const requiredInProduction = {
    MONGODB_URL: 'mongodb://fixture.invalid/', MONGODB_DB_NAME: 'fixture', RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture-secret', RAZORPAY_WEBHOOK_SECRET: 'fixture-webhook', TRUST_PROXY: '1'
};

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
    assert.deepEqual(settings.log, { level: 'debug', levelValid: true, pretty: false }, 'MANLY_DEBUG=1 is an alias for LOG_LEVEL=debug, even in production');
    assert.equal('UNRELATED' in settings, false);
    assert.ok(Object.isFrozen(settings) && Object.isFrozen(settings.mail.smtp));
    assert.throws(() => { settings.checkout.priceMode = 'x'; }, TypeError);
});

test('LOG_LEVEL picks the level; defaults are info in production, warn under test, debug locally', () => {
    const level = env => parseConfig(env).log.level;
    assert.equal(level({ NODE_ENV: 'production' }), 'info');
    assert.equal(level({ NODE_ENV: 'test' }), 'warn');
    assert.equal(level({}), 'debug');
    assert.equal(level({ NODE_ENV: 'production', LOG_LEVEL: ' WARN ' }), 'warn');
    assert.equal(level({ NODE_ENV: 'production', LOG_LEVEL: 'debug', MANLY_DEBUG: '' }), 'debug');
    assert.equal(level({ LOG_LEVEL: 'error', MANLY_DEBUG: '1' }), 'error', 'LOG_LEVEL wins over the alias');
    assert.equal(parseConfig({ LOG_LEVEL: 'loud' }).log.levelValid, false);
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
    await withEnv({ PORT: '8004', NODE_ENV: 'production', STOREFRONT_ORIGINS: 'https://shop.example', NOTIFY_EMAIL_MODE: 'none', NOTIFY_WHATSAPP_MODE: 'none', ...requiredInProduction }, () =>
        assert.equal(startupConfig().port, 8004));
    await withEnv({ PORT: undefined, NODE_ENV: 'test', STOREFRONT_ORIGINS: undefined }, () =>
        assert.equal(startupConfig().port, 8000));
});

test('notification email settings default to local, and production refuses local', async () => {
    assert.deepEqual(parseConfig({}).notify, { emailMode: 'local', resendApiKey: undefined, from: undefined, ownerEmail: undefined });
    assert.equal(parseConfig({ NOTIFY_EMAIL_MODE: ' resend ', OWNER_ALERT_EMAIL: ' owner@example.test ' }).notify.ownerEmail, 'owner@example.test');
    const production = { PORT: '8004', NODE_ENV: 'production', STOREFRONT_ORIGINS: 'https://shop.example' };
    for (const NOTIFY_EMAIL_MODE of [undefined, 'local']) {
        await withEnv({ ...production, NOTIFY_EMAIL_MODE }, () =>
            assert.throws(() => startupConfig(), { message: 'NOTIFY_EMAIL_MODE=local is not allowed in production' }));
    }
    await withEnv({ ...production, NOTIFY_EMAIL_MODE: 'smtp' }, () =>
        assert.throws(() => startupConfig(), { message: 'NOTIFY_EMAIL_MODE must be resend, local or none' }));
    await withEnv({ ...production, NOTIFY_EMAIL_MODE: 'resend', RESEND_API_KEY: undefined, NOTIFY_EMAIL_FROM: undefined }, () =>
        assert.throws(() => startupConfig(), { message: 'NOTIFY_EMAIL_MODE=resend needs RESEND_API_KEY and NOTIFY_EMAIL_FROM' }));
    await withEnv({ ...production, NOTIFY_EMAIL_MODE: 'resend', RESEND_API_KEY: 're_fixture', NOTIFY_EMAIL_FROM: 'Manly <orders@shop.example>', NOTIFY_WHATSAPP_MODE: 'none', ...requiredInProduction }, () =>
        assert.equal(startupConfig().notify.emailMode, 'resend'));
    await withEnv({ NODE_ENV: 'test', NOTIFY_EMAIL_MODE: undefined, PORT: '8004' }, () =>
        assert.equal(startupConfig().notify.emailMode, 'local'));
});

test('WhatsApp defaults to local outside production and to none in production; production refuses an explicit local', async () => {
    assert.equal(parseConfig({}).whatsapp.mode, 'local');
    assert.equal(parseConfig({ NODE_ENV: 'production' }).whatsapp.mode, 'none', 'WhatsApp is off, and not required, unless configured');
    assert.equal(parseConfig({ OWNER_ALERT_WHATSAPP: ' 9876543210 ' }).whatsapp.ownerNumber, '9876543210');
    const production = { PORT: '8004', NODE_ENV: 'production', STOREFRONT_ORIGINS: 'https://shop.example', NOTIFY_EMAIL_MODE: 'none' };
    for (const NOTIFY_WHATSAPP_MODE of ['local']) {
        await withEnv({ ...production, NOTIFY_WHATSAPP_MODE }, () =>
            assert.throws(() => startupConfig(), { message: 'NOTIFY_WHATSAPP_MODE=local is not allowed in production' }));
    }
    await withEnv({ ...production, NOTIFY_WHATSAPP_MODE: 'sms' }, () =>
        assert.throws(() => startupConfig(), { message: 'NOTIFY_WHATSAPP_MODE must be cloud, local or none' }));
    const cloud = { ...production, ...requiredInProduction, NOTIFY_WHATSAPP_MODE: 'cloud', WHATSAPP_TOKEN: 'tok', WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_APP_SECRET: 'sec', WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'ver' };
    for (const missing of ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN']) {
        await withEnv({ ...cloud, [missing]: undefined }, () =>
            assert.throws(() => startupConfig(), /NOTIFY_WHATSAPP_MODE=cloud needs/));
    }
    await withEnv(cloud, () => assert.equal(startupConfig().whatsapp.mode, 'cloud'));
    await withEnv({ ...production, ...requiredInProduction, NOTIFY_WHATSAPP_MODE: 'none' }, () => assert.equal(startupConfig().whatsapp.mode, 'none'));
});

test('production refuses to boot without its required settings and names only the missing ones', async () => {
    const production = {
        PORT: '8004', NODE_ENV: 'production', STOREFRONT_ORIGINS: 'https://shop.example,https://www.shop.example',
        NOTIFY_EMAIL_MODE: 'none', NOTIFY_WHATSAPP_MODE: 'none', ...requiredInProduction
    };
    await withEnv(production, () => assert.deepEqual(startupConfig().storefrontOrigins, ['https://shop.example', 'https://www.shop.example']));
    for (const key of Object.keys(requiredInProduction)) {
        for (const value of [undefined, '', '  ']) {
            await withEnv({ ...production, [key]: value }, () =>
                assert.throws(() => startupConfig(), { message: `Missing required production settings: ${key}` }));
        }
    }
    await withEnv({ ...production, MONGODB_URL: undefined, RAZORPAY_KEY_SECRET: undefined }, () =>
        assert.throws(() => startupConfig(), error => /MONGODB_URL, RAZORPAY_KEY_SECRET$/.test(error.message) && !/fixture/.test(error.message)));
    await withEnv({ ...production, NODE_ENV: 'test', MONGODB_URL: undefined, RAZORPAY_KEY_SECRET: undefined, TRUST_PROXY: undefined }, () =>
        assert.equal(startupConfig().production, false));
});

test('production refuses the Resend test sender and accepts a verified-domain sender', async () => {
    const production = { PORT: '8004', NODE_ENV: 'production', STOREFRONT_ORIGINS: 'https://shop.example', NOTIFY_EMAIL_MODE: 'resend', RESEND_API_KEY: 're_fixture', ...requiredInProduction };
    for (const NOTIFY_EMAIL_FROM of ['onboarding@resend.dev', 'Manly <onboarding@resend.dev>', 'Manly <Orders@Resend.dev>']) {
        await withEnv({ ...production, NOTIFY_EMAIL_FROM }, () =>
            assert.throws(() => startupConfig(), /not the Resend test sender/));
    }
    await withEnv({ ...production, NOTIFY_EMAIL_FROM: 'Manly <orders@shop.example>' }, () => assert.equal(startupConfig().notify.emailMode, 'resend'));
    await withEnv({ ...production, NODE_ENV: 'test', NOTIFY_EMAIL_FROM: 'onboarding@resend.dev' }, () => assert.equal(startupConfig().notify.emailMode, 'resend'));
});

test('STORAGE_PROVIDER defaults to mongo; r2 needs its settings and an https public URL', async () => {
    assert.equal(parseConfig({}).storage.provider, 'mongo');
    assert.equal(parseConfig({}).storage.cacheBytes, 64 * 1024 * 1024);
    assert.equal(parseConfig({ IMAGE_CACHE_MB: '0' }).storage.cacheBytes, 0);
    assert.equal(parseConfig({ IMAGE_CACHE_MB: 'x' }).storage.cacheBytes, 64 * 1024 * 1024);
    const r2 = { NODE_ENV: 'test', PORT: '8004', STORAGE_PROVIDER: 'r2', R2_ACCOUNT_ID: 'acc', R2_ACCESS_KEY_ID: 'key', R2_SECRET_ACCESS_KEY: 'secret',
        R2_BUCKET: 'photos', R2_PUBLIC_BASE_URL: 'https://img.shop.example/' };
    await withEnv(r2, () => assert.equal(startupConfig().storage.r2.publicBaseUrl, 'https://img.shop.example'));
    await withEnv({ ...r2, STORAGE_PROVIDER: 'ftp' }, () => assert.throws(() => startupConfig(), { message: 'STORAGE_PROVIDER must be mongo or r2' }));
    await withEnv({ ...r2, R2_BUCKET: undefined, R2_ACCOUNT_ID: ' ' }, () =>
        assert.throws(() => startupConfig(), { message: 'STORAGE_PROVIDER=r2 needs R2_ACCOUNT_ID, R2_BUCKET' }));
    await withEnv({ ...r2, R2_PUBLIC_BASE_URL: 'http://img.shop.example' }, () =>
        assert.throws(() => startupConfig(), { message: 'R2_PUBLIC_BASE_URL must be an https URL' }));
});
