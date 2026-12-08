import { createHash, randomBytes } from 'node:crypto';
import { Session } from '../models/session.model.js';
import { config } from '../config.js';

export const cookieName = 'manly_session';
export const hashSecret = value => createHash('sha256').update(value).digest('hex');
export const randomSecret = () => randomBytes(32).toString('hex');
const cookieOptions = () => ({
    httpOnly: true, secure: config().production,
    sameSite: 'lax', path: '/'
});
export function clearSessionCookie(res) {
    res.clearCookie(cookieName, cookieOptions());
}
export async function startSession(req, res, user) {
    const token = randomSecret();
    const maxAge = (user.isAdmin === true ? 8 : 7 * 24) * 60 * 60 * 1000;
    await Session.create({ tokenHash: hashSecret(token), user: user._id,
        authVersion: user.authVersion ?? 0, expiresAt: new Date(Date.now() + maxAge) });
    const old = req.cookies?.[cookieName];
    if (old) await Session.deleteOne({ tokenHash: hashSecret(old) });
    res.cookie(cookieName, token, { ...cookieOptions(), maxAge });
}
export function publicUser(user) {
    return {
        id: String(user._id), username: user.username, fullname: user.fullname,
        email: user.email, phone: user.phone ?? null, address: user.address ?? null,
        avatar: user.avatar ?? null, role: user.isAdmin === true ? 'owner' : 'customer'
    };
}
