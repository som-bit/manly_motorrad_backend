import { indianMobile, normalizeIndianMobile, optInFlag } from '../../utils/customer-validation.js';
import { invalid, body, text, email, password } from '../../utils/request-validation.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { publicUser, cookieName, clearSessionCookie, setSessionCookie } from '../../utils/auth-session.js';
import {
    changePassword as replaceOwnPassword, registerCustomer, requestPasswordReset, resetPassword as resetWithToken,
    updateProfile as saveProfile, verifyLogin
} from '../../services/accounts/account.service.js';
import { consentFields } from '../../services/accounts/whatsapp-consent.service.js';
import { createSession, endSession } from '../../services/accounts/session.service.js';
import { recoveryConfig } from '../../services/notifications/recovery.service.js';
import { mergeGuestCart } from '../guest-cart.controller.js';

function optional(value, field) {
    if (value === null) return null;
    return text(value, field, field === 'phone' ? 40 : 1000);
}
// Signs the user in on this browser, replacing any earlier session cookie.
async function startSession(req, res, user) {
    const { token, maxAge } = await createSession(user, req.cookies?.[cookieName]);
    setSessionCookie(res, token, maxAge);
}
function userResponse(res, status, user, message) {
    return res.status(status).json(new ApiResponse(status, { user: publicUser(user) }, message));
}

export const createUser = asyncHandler(async (req, res) => {
    const b = body(req, ['username', 'fullname', 'email', 'password', 'phone', 'address', 'whatsappOptIn'], ['username', 'fullname', 'email', 'password']);
    const data = { username: text(b.username, 'username', 100).toLowerCase(),
        fullname: text(b.fullname, 'fullname', 200), email: email(b.email), password: password(b.password), isAdmin: false };
    for (const field of ['phone', 'address']) if (b[field] !== undefined) data[field] = optional(b[field], field);
    if (b.whatsappOptIn !== undefined) Object.assign(data, consentFields(optInFlag(b.whatsappOptIn), data.phone));
    const user = await registerCustomer(data);
    await startSession(req, res, user);
    await mergeGuestCart(req, res, user);
    return userResponse(res, 201, user, 'User created successfully');
});

export const login = asyncHandler(async (req, res) => {
    const b = body(req, ['loginField', 'password'], ['loginField', 'password']);
    const field = text(b.loginField, 'loginField', 254).toLowerCase();
    if (Buffer.byteLength(b.password, 'utf8') > 72) invalid('password', 'Must contain at most 72 UTF-8 bytes');
    const user = await verifyLogin(field, b.password);
    await startSession(req, res, user);
    await mergeGuestCart(req, res, user);
    return userResponse(res, 200, user, 'Login successful');
});

export const logout = asyncHandler(async (req, res) => {
    if (req.body !== undefined) body(req, []);
    const token = req.cookies?.[cookieName];
    if (token) await endSession(token);
    clearSessionCookie(res);
    res.json(new ApiResponse(200, null, 'Logout successful'));
});

export const currentUser = asyncHandler(async (req, res) =>
    userResponse(res, 200, req.user, 'Current user retrieved successfully'));

export const updateProfile = asyncHandler(async (req, res) => {
    const b = body(req, ['fullname', 'phone', 'address', 'accountDetails', 'whatsappOptIn']);
    if (!Object.keys(b).length) invalid('body', 'At least one profile field is required');
    const updates = {};
    if (b.accountDetails !== undefined && b.accountDetails !== true) {
        invalid('accountDetails', 'Use true to save account details');
    }
    if (b.accountDetails === true) {
        updates.fullname = text(b.fullname, 'fullname', 200);
        updates.phone = indianMobile(b.phone);
    } else {
        if (b.fullname !== undefined) updates.fullname = text(b.fullname, 'fullname', 200);
        if (b.phone !== undefined) updates.phone = normalizeIndianMobile(b.phone) ?? optional(b.phone, 'phone');
    }
    if (b.address !== undefined) updates.address = optional(b.address, 'address');
    // Consent is bound to the phone it was given for: a new phone ends it unless this request opts in again.
    const phone = updates.phone ?? req.user.phone;
    const optIn = b.whatsappOptIn === undefined ? undefined : optInFlag(b.whatsappOptIn);
    const rebinding = optIn === true && normalizeIndianMobile(phone) !== req.user.whatsappOptInNumber;
    const phoneChanged = req.user.whatsappOptIn === true && updates.phone !== undefined &&
        normalizeIndianMobile(updates.phone) !== req.user.whatsappOptInNumber;
    if (rebinding || (optIn !== undefined && optIn !== (req.user.whatsappOptIn === true))) {
        Object.assign(updates, consentFields(optIn, phone));
    } else if (phoneChanged && optIn !== true) {
        Object.assign(updates, consentFields(false));
    }
    const user = await saveProfile(req.user._id, updates);
    return userResponse(res, 200, user, 'Profile updated successfully');
});

export const forgotPassword = asyncHandler(async (req, res) => {
    const b = body(req, ['email'], ['email']);
    const address = email(b.email);
    const config = recoveryConfig(req.app.locals.recoveryMailer);
    if (!config) throw new ApiError(503, 'Password recovery is temporarily unavailable');
    await requestPasswordReset(address, config);
    res.status(202).json(new ApiResponse(202, null, 'If an account exists, password reset instructions will be sent'));
});

export const resetPassword = asyncHandler(async (req, res) => {
    const b = body(req, ['token', 'password'], ['token', 'password']);
    const nextPassword = password(b.password);
    if (!recoveryConfig(req.app.locals.recoveryMailer)) throw new ApiError(503, 'Password recovery is temporarily unavailable');
    if (!/^[a-f0-9]{64}$/.test(b.token)) throw new ApiError(400, 'Invalid or expired reset token');
    await resetWithToken(b.token, nextPassword);
    clearSessionCookie(res);
    res.json(new ApiResponse(200, null, 'Password reset successful'));
});

export const changePassword = asyncHandler(async (req, res) => {
    const b = body(req, ['currentPassword', 'password'], ['currentPassword', 'password']);
    const nextPassword = password(b.password);
    if (Buffer.byteLength(b.currentPassword, 'utf8') > 72) invalid('currentPassword', 'Must contain at most 72 UTF-8 bytes');
    await replaceOwnPassword(req.user._id, req.session.authVersion, b.currentPassword, nextPassword);
    clearSessionCookie(res);
    res.json(new ApiResponse(200, null, 'Password changed successfully'));
});
