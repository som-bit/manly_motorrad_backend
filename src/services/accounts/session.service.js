import { Session } from '../../models/session.model.js';
import { hashSecret, randomSecret } from '../../utils/auth-session.js';

// Owners get 8-hour sessions, customers 7 days. Only the token's hash is
// stored. A previous token from the same browser is revoked.
// Returns { token, maxAge } for the cookie.
export async function createSession(user, previousToken = null) {
    const token = randomSecret();
    const maxAge = (user.isAdmin === true ? 8 : 7 * 24) * 60 * 60 * 1000;
    await Session.create({ tokenHash: hashSecret(token), user: user._id,
        authVersion: user.authVersion ?? 0, expiresAt: new Date(Date.now() + maxAge) });
    if (previousToken) await endSession(previousToken);
    return { token, maxAge };
}

export async function endSession(token) {
    await Session.deleteOne({ tokenHash: hashSecret(token) });
}

export async function endUserSessions(userId) {
    await Session.deleteMany({ user: userId });
}
