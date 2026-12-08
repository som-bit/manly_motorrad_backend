import { config } from '../../config.js';

// Password recovery needs a mailer and a reset page URL (HTTPS in production,
// where the local mailer is refused). Returns { mailer, url } or null when
// recovery is unavailable.
export function recoveryConfig(mailer) {
    const { production, mail } = config();
    const url = mail.passwordResetUrl;
    if (!mailer?.sendPasswordReset || !url || (production && mailer.localOnly)) return null;
    try {
        const parsed = new URL(url);
        if (production ? parsed.protocol !== 'https:' : !['http:', 'https:'].includes(parsed.protocol)) return null;
        return { mailer, url: parsed };
    } catch { return null; }
}
