import { config } from './config.js';
import { createLocalOutboxChannel } from './services/notifications/providers/local-outbox.provider.js';
import { createWhatsappCloudChannel } from './services/notifications/providers/whatsapp-cloud.provider.js';
import { createWhatsappLocalChannel } from './services/notifications/providers/whatsapp-local.provider.js';
import { createResendChannel } from './services/notifications/providers/resend.provider.js';
import { createLocalMailAdapter } from './services/notifications/providers/local.provider.js';
import { createEnvironmentMailAdapter } from './services/notifications/providers/smtp.provider.js';
import { razorpayProvider } from './services/payments/providers/razorpay.provider.js';
import { createSentryReporter } from './services/observability/providers/sentry.provider.js';
import { mongoStorage } from './services/storage/providers/mongo.provider.js';
import { createR2Provider } from './services/storage/providers/r2.provider.js';
import { staticPincodeProvider } from './services/shipping/providers/static-pincode.provider.js';

// Picks the external providers. A new provider is a new file under
// src/services/<domain>/providers/ and one line here.
const providers = Object.freeze({ payments: razorpayProvider, shipping: staticPincodeProvider });

export const getProviders = () => providers;

// A connected payment gateway (see razorpay.provider.js); 503 when unavailable.
export const paymentGateway = () => providers.payments.connect();

// The password-recovery mailer for MAIL_MODE: smtp (a durable queue), local
// (in memory, never in production) or none (null: recovery is unavailable).
export function createMailer(settings = config()) {
    if (settings.mail.mode === 'smtp') return createEnvironmentMailAdapter(settings);
    if (settings.mail.mode === 'local' && !settings.production) return createLocalMailAdapter();
    return null;
}

let channelOverride = null;

// Tests inject a fake channel set ({ email, whatsapp }). Production refuses it.
export function setNotificationChannelsForTests(channels) {
    if (channels && config().production) throw new Error('A test notification channel cannot be used in production');
    channelOverride = channels;
}

// The notification channels: email for NOTIFY_EMAIL_MODE (resend, local or none)
// and whatsapp for NOTIFY_WHATSAPP_MODE (cloud, local or none). Local channels
// write files to tmp/outbox and never run in production. Each channel is
// { send({ to, template, data }) } returning { providerMessageId }; a mode
// with no channel leaves its notifications skipped.
export function notificationChannels(settings = config()) {
    if (channelOverride) return channelOverride;
    const { emailMode, resendApiKey, from } = settings.notify;
    const { mode, token, phoneNumberId } = settings.whatsapp;
    const channels = {};
    if (emailMode === 'resend') channels.email = createResendChannel({ apiKey: resendApiKey, from });
    else if (emailMode === 'local' && !settings.production) channels.email = createLocalOutboxChannel();
    if (mode === 'cloud') channels.whatsapp = createWhatsappCloudChannel({ token, phoneNumberId });
    else if (mode === 'local' && !settings.production) channels.whatsapp = createWhatsappLocalChannel();
    return channels;
}

let storageOverride = null;
let r2Cache = null;

// Tests inject a fake photo store under a provider name ({ mongo, r2 }). Production refuses it.
export function setStorageProvidersForTests(providers) {
    if (providers && config().production) throw new Error('A test storage provider cannot be used in production');
    storageOverride = providers;
}

function r2Provider(settings) {
    const key = JSON.stringify(settings.storage.r2);
    if (r2Cache?.key !== key) r2Cache = { key, provider: createR2Provider(settings.storage.r2) };
    return r2Cache.provider;
}

// Photo storage by name ('mongo' or 'r2'). Each photo records where it lives,
// so a photo is always read from the provider that wrote it.
export function storageProvider(name, settings = config()) {
    if (storageOverride?.[name]) return storageOverride[name];
    if (name === 'r2') return r2Provider(settings);
    return mongoStorage;
}

// Where new uploads go: STORAGE_PROVIDER (default mongo).
export const activeStorage = (settings = config()) => storageProvider(settings.storage.provider, settings);

let reporterOverride;
let reporterCache = null;

// Tests inject a fake reporter ({ capture(error, context) }); null turns reporting off. Production refuses it.
export function setErrorReporterForTests(reporter) {
    if (reporter && config().production) throw new Error('A test error reporter cannot be used in production');
    reporterOverride = reporter;
}

// The error tracker, or null unless SENTRY_DSN is set (and valid).
export function errorReporter(settings = config()) {
    if (reporterOverride !== undefined) return reporterOverride;
    if (!settings.sentryDsn) return null;
    if (reporterCache?.dsn !== settings.sentryDsn) {
        reporterCache = { dsn: settings.sentryDsn, reporter: createSentryReporter({ dsn: settings.sentryDsn, environment: settings.production ? 'production' : 'development' }) };
    }
    return reporterCache.reporter;
}
