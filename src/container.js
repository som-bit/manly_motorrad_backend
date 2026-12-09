import { config } from './config.js';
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
