import { createHash, randomBytes } from 'node:crypto';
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
export function setSessionCookie(res, token, maxAge) {
    res.cookie(cookieName, token, { ...cookieOptions(), maxAge });
}
export function publicUser(user) {
    return {
        id: String(user._id), username: user.username, fullname: user.fullname,
        email: user.email, phone: user.phone ?? null, address: user.address ?? null,
        avatar: user.avatar ?? null, whatsappOptIn: user.whatsappOptIn === true, role: user.isAdmin === true ? 'owner' : 'customer'
    };
}
