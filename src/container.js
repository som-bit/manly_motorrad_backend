import { config } from './config.js';
import { createLocalOutboxChannel } from './services/notifications/providers/local-outbox.provider.js';
import { createWhatsappCloudChannel } from './services/notifications/providers/whatsapp-cloud.provider.js';
import { createWhatsappLocalChannel } from './services/notifications/providers/whatsapp-local.provider.js';
import { createResendChannel } from './services/notifications/providers/resend.provider.js';
import { createLocalMailAdapter } from './services/notifications/providers/local.provider.js';
import { createEnvironmentMailAdapter } from './services/notifications/providers/smtp.provider.js';
import { razorpayProvider } from './services/payments/providers/razorpay.provider.js';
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
