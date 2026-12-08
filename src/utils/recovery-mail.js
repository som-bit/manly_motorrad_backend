import { config } from '../config.js';

// Explicitly local/test only. No HTTP mailbox, console tokens, or real delivery.
export function createLocalMailAdapter() {
    const messages = [];
    return {
        localOnly: true,
        messages,
        async sendPasswordReset(message) {
            if (messages.length >= 100) messages.shift();
            messages.push({ ...message });
        }
    };
}

export function recoveryConfig(req) {
    const mailer = req.app.locals.recoveryMailer;
    const { production, mail } = config();
    const url = mail.passwordResetUrl;
    if (!mailer?.sendPasswordReset || !url || (production && mailer.localOnly)) return null;
    try {
        const parsed = new URL(url);
        if (production ? parsed.protocol !== 'https:' : !['http:', 'https:'].includes(parsed.protocol)) return null;
        return { mailer, url: parsed };
    } catch { return null; }
}
