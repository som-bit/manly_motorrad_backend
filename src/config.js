import { z } from 'zod';

// Every environment variable the API reads, in one place. Nothing else in src/
// reads process.env. Values a feature validates itself (checkout, Razorpay,
// reservation minutes, mail) stay raw strings here, so a bad value keeps its
// feature-level response (for example a 503) instead of failing the boot.
const text = z.string().optional();
const envSchema = z.object({
    NODE_ENV: text, PORT: text, TRUST_PROXY: text, ENABLE_SWAGGER: text,
    CORS_ORIGIN: text, STOREFRONT_ORIGINS: text,
    MONGODB_URL: text, MONGODB_DB_NAME: text,
    LOG_LEVEL: text, MANLY_DEBUG: text, MANLY_LOG_FORMAT: text,
    AUTH_MAIL_MODE: text, PASSWORD_RESET_URL: text, AUTH_MAIL_ENCRYPTION_KEY: text,
    NOTIFY_EMAIL_MODE: text, RESEND_API_KEY: text, NOTIFY_EMAIL_FROM: text, OWNER_ALERT_EMAIL: text,
    NOTIFY_WHATSAPP_MODE: text, WHATSAPP_TOKEN: text, WHATSAPP_PHONE_NUMBER_ID: text, WHATSAPP_WABA_ID: text,
    WHATSAPP_APP_SECRET: text, WHATSAPP_WEBHOOK_VERIFY_TOKEN: text, OWNER_ALERT_WHATSAPP: text,
    SMTP_HOST: text, SMTP_PORT: text, SMTP_SECURE: text, SMTP_USER: text, SMTP_PASSWORD: text, SMTP_FROM: text,
    RAZORPAY_KEY_ID: text, RAZORPAY_KEY_SECRET: text, RAZORPAY_WEBHOOK_SECRET: text,
    STORAGE_PROVIDER: text, IMAGE_CACHE_MB: text,
    R2_ACCOUNT_ID: text, R2_ACCESS_KEY_ID: text, R2_SECRET_ACCESS_KEY: text, R2_BUCKET: text, R2_PUBLIC_BASE_URL: text,
    SENTRY_DSN: text,
    CHECKOUT_SERVICEABLE_PINCODES: text, CHECKOUT_FLAT_SHIPPING_PAISE: text,
    CHECKOUT_PRICE_MODE: text, CHECKOUT_RESERVATION_MINUTES: text
});
const keys = Object.keys(envSchema.shape);

function deepFreeze(value) {
    for (const child of Object.values(value)) if (child && typeof child === 'object') deepFreeze(child);
    return Object.freeze(value);
}

const list = value => (value || '').split(',').map(entry => entry.trim()).filter(Boolean);

// Outside production, a localhost storefront is also reachable as 127.0.0.1,
// and browsers treat the two as different origins. Listed origins stay first:
// links in emails and messages use the first one.
const loopbackAlias = origin => {
    try {
        const url = new URL(origin);
        if (url.hostname !== 'localhost') return [];
        url.hostname = '127.0.0.1';
        return [url.origin];
    } catch {
        return [];
    }
};
const withLoopbackAliases = origins => [...new Set([...origins, ...origins.flatMap(loopbackAlias)])];

export const logLevels = ['debug', 'info', 'warn', 'error'];

// LOG_LEVEL wins; MANLY_DEBUG=1 is the older alias for debug. Without either:
// info in production, warn under tests (quiet output), debug everywhere else.
function logLevel(raw, production) {
    const wanted = raw.LOG_LEVEL?.trim().toLowerCase();
    if (logLevels.includes(wanted)) return wanted;
    if (raw.MANLY_DEBUG === '1') return 'debug';
    if (production) return 'info';
    return raw.NODE_ENV === 'test' ? 'warn' : 'debug';
}

// In-memory photo cache size. 0 turns it off; the default is small enough for a 512 MB instance.
function imageCacheBytes(megabytes) {
    const value = megabytes?.trim() ? Number(megabytes) : 64;
    return Number.isFinite(value) && value >= 0 ? Math.floor(value * 1024 * 1024) : 64 * 1024 * 1024;
}

export function parseConfig(env) {
    const raw = envSchema.parse(Object.fromEntries(keys.map(key => [key, env[key]])));
    const production = raw.NODE_ENV === 'production';
    const origins = list(raw.STOREFRONT_ORIGINS);
    // Who may read the public catalogue from a browser: CORS_ORIGIN (comma list) if
    // set, otherwise the storefront origins in production. null (any origin) is only
    // possible outside production, where nothing is configured.
    const corsOrigins = list(raw.CORS_ORIGIN);
    const catalogueOrigins = corsOrigins.length ? corsOrigins : (production ? origins : null);
    return deepFreeze({
        production,
        port: Number(raw.PORT || 8000),
        trustProxy: raw.TRUST_PROXY,
        swagger: !production && raw.ENABLE_SWAGGER === '1',
        catalogueOrigins,
        storefrontOrigins: production ? origins : withLoopbackAliases(origins),
        mongo: { url: raw.MONGODB_URL, dbName: raw.MONGODB_DB_NAME?.trim() || undefined },
        log: { level: logLevel(raw, production), levelValid: !raw.LOG_LEVEL?.trim() || logLevels.includes(raw.LOG_LEVEL.trim().toLowerCase()), pretty: !production && raw.MANLY_LOG_FORMAT !== 'json' },
        mail: {
            mode: raw.AUTH_MAIL_MODE, passwordResetUrl: raw.PASSWORD_RESET_URL, encryptionKey: raw.AUTH_MAIL_ENCRYPTION_KEY,
            smtp: {
                host: raw.SMTP_HOST, port: raw.SMTP_PORT, secure: raw.SMTP_SECURE,
                user: raw.SMTP_USER, password: raw.SMTP_PASSWORD, from: raw.SMTP_FROM
            }
        },
        notify: {
            emailMode: raw.NOTIFY_EMAIL_MODE?.trim() || 'local', resendApiKey: raw.RESEND_API_KEY,
            from: raw.NOTIFY_EMAIL_FROM?.trim(), ownerEmail: raw.OWNER_ALERT_EMAIL?.trim()
        },
        whatsapp: {
            mode: raw.NOTIFY_WHATSAPP_MODE?.trim() || (production ? 'none' : 'local'), token: raw.WHATSAPP_TOKEN, phoneNumberId: raw.WHATSAPP_PHONE_NUMBER_ID?.trim(),
            wabaId: raw.WHATSAPP_WABA_ID?.trim(), appSecret: raw.WHATSAPP_APP_SECRET, verifyToken: raw.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
            ownerNumber: raw.OWNER_ALERT_WHATSAPP?.trim()
        },
        storage: {
            provider: raw.STORAGE_PROVIDER?.trim() || 'mongo',
            cacheBytes: imageCacheBytes(raw.IMAGE_CACHE_MB),
            r2: {
                accountId: raw.R2_ACCOUNT_ID?.trim(), accessKeyId: raw.R2_ACCESS_KEY_ID?.trim(), secretAccessKey: raw.R2_SECRET_ACCESS_KEY?.trim(),
                bucket: raw.R2_BUCKET?.trim(), publicBaseUrl: raw.R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '')
            }
        },
        sentryDsn: raw.SENTRY_DSN?.trim() || undefined,
        razorpay: { keyId: raw.RAZORPAY_KEY_ID, keySecret: raw.RAZORPAY_KEY_SECRET, webhookSecret: raw.RAZORPAY_WEBHOOK_SECRET },
        checkout: {
            serviceablePincodes: raw.CHECKOUT_SERVICEABLE_PINCODES, flatShippingPaise: raw.CHECKOUT_FLAT_SHIPPING_PAISE,
            priceMode: raw.CHECKOUT_PRICE_MODE, reservationMinutes: raw.CHECKOUT_RESERVATION_MINUTES
        }
    });
}

// The config for the current environment. In a running server the environment
// does not change, so this parses once; tests that change process.env get a
// fresh parse because the cache is keyed on the raw values.
let cached = null;
export function config() {
    const fingerprint = keys.map(key => process.env[key] ?? '\u0000').join('\u0001');
    if (cached?.fingerprint !== fingerprint) cached = { fingerprint, value: parseConfig(process.env) };
    return cached.value;
}

const httpsOrigin = origin => {
    try {
        const url = new URL(origin);
        return url.protocol === 'https:' && url.origin === origin;
    } catch {
        return false;
    }
};

const portMessage = 'PORT must be a valid TCP port';
const startupSchema = z.object({
    port: z.number({ error: portMessage }).int(portMessage).min(1, portMessage).max(65535, portMessage),
    production: z.boolean(),
    storefrontOrigins: z.array(z.string())
}).refine(({ production, storefrontOrigins }) => !production ||
    (storefrontOrigins.length > 0 && storefrontOrigins.every(httpsOrigin)), {
    message: 'STOREFRONT_ORIGINS must contain exact HTTPS origins in production'
});

const emailModes = ['resend', 'local', 'none'];
const headerSafe = value => !/[\r\n]/.test(value ?? '');

function notifyProblem({ production, notify }) {
    if (!emailModes.includes(notify.emailMode)) return 'NOTIFY_EMAIL_MODE must be resend, local or none';
    if (production && notify.emailMode === 'local') return 'NOTIFY_EMAIL_MODE=local is not allowed in production';
    if (notify.emailMode === 'resend' && (!notify.resendApiKey || !notify.from)) {
        return 'NOTIFY_EMAIL_MODE=resend needs RESEND_API_KEY and NOTIFY_EMAIL_FROM';
    }
    // Resend's shared test sender only delivers to the account owner; real customers would get nothing.
    if (production && notify.emailMode === 'resend' && /@resend\.dev>?\s*$/i.test(notify.from)) {
        return 'NOTIFY_EMAIL_FROM must use your verified domain, not the Resend test sender (resend.dev), in production';
    }
    if (!headerSafe(notify.from) || !headerSafe(notify.ownerEmail)) return 'Notification email addresses must be single-line';
    return null;
}

const whatsappModes = ['cloud', 'local', 'none'];

const storageProviders = ['mongo', 'r2'];

function storageProblem({ production, storage }) {
    if (!storageProviders.includes(storage.provider)) return 'STORAGE_PROVIDER must be mongo or r2';
    if (storage.provider !== 'r2') return null;
    const { accountId, accessKeyId, secretAccessKey, bucket, publicBaseUrl } = storage.r2;
    const missing = [[accountId, 'R2_ACCOUNT_ID'], [accessKeyId, 'R2_ACCESS_KEY_ID'], [secretAccessKey, 'R2_SECRET_ACCESS_KEY'],
        [bucket, 'R2_BUCKET'], [publicBaseUrl, 'R2_PUBLIC_BASE_URL']].filter(([value]) => !value).map(([, name]) => name);
    if (missing.length) return `STORAGE_PROVIDER=r2 needs ${missing.join(', ')}`;
    if (!/^https:\/\/[^/\s]+(?:\/[^\s]*)?$/.test(publicBaseUrl) && (production || !/^http:\/\/localhost/.test(publicBaseUrl))) {
        return 'R2_PUBLIC_BASE_URL must be an https URL';
    }
    return null;
}

function whatsappProblem({ production, whatsapp }) {
    if (!whatsappModes.includes(whatsapp.mode)) return 'NOTIFY_WHATSAPP_MODE must be cloud, local or none';
    if (production && whatsapp.mode === 'local') return 'NOTIFY_WHATSAPP_MODE=local is not allowed in production';
    const missing = whatsapp.mode === 'cloud' && !(whatsapp.token && whatsapp.phoneNumberId && whatsapp.appSecret && whatsapp.verifyToken);
    if (missing) return 'NOTIFY_WHATSAPP_MODE=cloud needs WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET and WHATSAPP_WEBHOOK_VERIFY_TOKEN';
    return null;
}

// Settings a production deploy cannot work without. Only names are reported, never values.
function productionProblem({ production, mongo, razorpay, trustProxy }) {
    if (!production) return null;
    const missing = [
        [mongo.url, 'MONGODB_URL'], [mongo.dbName, 'MONGODB_DB_NAME'], [razorpay.keyId, 'RAZORPAY_KEY_ID'],
        [razorpay.keySecret, 'RAZORPAY_KEY_SECRET'], [razorpay.webhookSecret, 'RAZORPAY_WEBHOOK_SECRET'], [trustProxy, 'TRUST_PROXY']
    ].filter(([value]) => !value?.trim()).map(([, name]) => name);
    return missing.length ? `Missing required production settings: ${missing.join(', ')}` : null;
}

// Checks run once at boot. Throws a plain Error with the first problem.
export function startupConfig() {
    const settings = config();
    const result = startupSchema.safeParse(settings);
    if (!result.success) throw new Error(result.error.issues[0].message);
    if (!settings.log.levelValid) throw new Error('LOG_LEVEL must be debug, info, warn or error');
    const problem = notifyProblem(settings) ?? whatsappProblem(settings) ?? storageProblem(settings) ?? productionProblem(settings);
    if (problem) throw new Error(problem);
    return settings;
}
