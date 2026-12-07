import bcrypt from 'bcrypt';
import { indianMobile, normalizeIndianMobile } from '../../utils/customer-validation.js';
import { invalid, body, text, email, password } from '../../utils/request-validation.js';
import { User } from '../../models/user.model.js';
import { Session } from '../../models/session.model.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { publicUser, startSession, cookieName, clearSessionCookie, hashSecret, randomSecret } from '../../utils/auth-session.js';
import { recoveryConfig } from '../../utils/recovery-mail.js';
import { mergeGuestCart } from '../guest-cart.controller.js';

function optional(value, field) {
    if (value === null) return null;
    return text(value, field, field === 'phone' ? 40 : 1000);
}
function userResponse(res, status, user, message) {
    return res.status(status).json(new ApiResponse(status, { user: publicUser(user) }, message));
}

export const createUser = asyncHandler(async (req, res) => {
    const b = body(req, ['username', 'fullname', 'email', 'password', 'phone', 'address'], ['username', 'fullname', 'email', 'password']);
    const data = { username: text(b.username, 'username', 100).toLowerCase(),
        fullname: text(b.fullname, 'fullname', 200), email: email(b.email), password: password(b.password), isAdmin: false };
    for (const field of ['phone', 'address']) if (b[field] !== undefined) data[field] = optional(b[field], field);
    if (await User.exists({ $or: [{ username: data.username }, { email: data.email }] })) {
        throw new ApiError(409, 'Username or email already exists');
    }
    let user;
    try { user = await User.create(data); }
    catch (error) {
        if (error.code === 11000) throw new ApiError(409, 'Username or email already exists');
        throw error;
    }
    await startSession(req, res, user);
    await mergeGuestCart(req, res, user);
    return userResponse(res, 201, user, 'User created successfully');
});

const dummyHash = bcrypt.hashSync('not-an-account-password', 10);
export const login = asyncHandler(async (req, res) => {
    const b = body(req, ['loginField', 'password'], ['loginField', 'password']);
    const field = text(b.loginField, 'loginField', 254).toLowerCase();
    if (Buffer.byteLength(b.password, 'utf8') > 72) invalid('password', 'Must contain at most 72 UTF-8 bytes');
    const user = await User.findOne({ $or: [{ username: field }, { email: field }] }).select('+password +authVersion');
    const correct = await bcrypt.compare(b.password, user?.password || dummyHash);
    if (!user || !correct) throw new ApiError(401, 'Invalid username or password');
    await startSession(req, res, user);
    await mergeGuestCart(req, res, user);
    return userResponse(res, 200, user, 'Login successful');
});

export const logout = asyncHandler(async (req, res) => {
    if (req.body !== undefined) body(req, []);
    const token = req.cookies?.[cookieName];
    if (token) await Session.deleteOne({ tokenHash: hashSecret(token) });
    clearSessionCookie(res);
    res.json(new ApiResponse(200, null, 'Logout successful'));
});

export const currentUser = asyncHandler(async (req, res) =>
    userResponse(res, 200, req.user, 'Current user retrieved successfully'));

export const updateProfile = asyncHandler(async (req, res) => {
    const b = body(req, ['fullname', 'phone', 'address', 'accountDetails']);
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
    const user = await User.findByIdAndUpdate(req.user._id, { $set: updates }, { new: true, runValidators: true });
    if (!user) throw new ApiError(401, 'Authentication required');
    return userResponse(res, 200, user, 'Profile updated successfully');
});

export const forgotPassword = asyncHandler(async (req, res) => {
    const b = body(req, ['email'], ['email']);
    const address = email(b.email);
    const config = recoveryConfig(req);
    if (!config) throw new ApiError(503, 'Password recovery is temporarily unavailable');
    const token = randomSecret();
    const tokenHash = hashSecret(token);
    const user = await User.findOneAndUpdate({ email: address }, { $set: {
        resetTokenHash: tokenHash, resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000)
    } });
    // Queue uniformly; a provider worker must suppress deliver=false jobs.
    config.url.hash = new URLSearchParams({ token }).toString();
    try {
        await config.mailer.sendPasswordReset({ to: address, url: config.url.toString(), deliver: !!user });
    } catch {
        if (user) await User.updateOne({ _id: user._id, resetTokenHash: tokenHash }, { $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1 } });
        throw new ApiError(503, 'Password recovery is temporarily unavailable');
    }
    res.status(202).json(new ApiResponse(202, null, 'If an account exists, password reset instructions will be sent'));
});

export const resetPassword = asyncHandler(async (req, res) => {
    const b = body(req, ['token', 'password'], ['token', 'password']);
    const nextPassword = password(b.password);
    if (!recoveryConfig(req)) throw new ApiError(503, 'Password recovery is temporarily unavailable');
    if (!/^[a-f0-9]{64}$/.test(b.token)) throw new ApiError(400, 'Invalid or expired reset token');
    const hashedPassword = await bcrypt.hash(nextPassword, 10);
    const user = await replacePassword({ resetTokenHash: hashSecret(b.token), resetTokenExpiresAt: { $gt: new Date() } }, hashedPassword, res);
    if (!user) throw new ApiError(400, 'Invalid or expired reset token');
    res.json(new ApiResponse(200, null, 'Password reset successful'));
});

// Compare-and-set prevents concurrent reset/change requests from overwriting a newer password.
async function replacePassword(filter, hashedPassword, res) {
    const user = await User.findOneAndUpdate(filter, {
        $set: { password: hashedPassword }, $inc: { authVersion: 1 },
        $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1, refreashtoken: 1 }
    });
    if (user) {
        await Session.deleteMany({ user: user._id });
        clearSessionCookie(res);
    }
    return user;
}

export const changePassword = asyncHandler(async (req, res) => {
    const b = body(req, ['currentPassword', 'password'], ['currentPassword', 'password']);
    const nextPassword = password(b.password);
    if (Buffer.byteLength(b.currentPassword, 'utf8') > 72) invalid('currentPassword', 'Must contain at most 72 UTF-8 bytes');
    const user = await User.findById(req.user._id).select('+password +authVersion');
    if (!user || (user.authVersion ?? 0) !== req.session.authVersion) throw new ApiError(401, 'Authentication required');
    if (!await bcrypt.compare(b.currentPassword, user.password)) throw new ApiError(401, 'Current password is incorrect');
    const changed = await replacePassword({ _id: user._id, password: user.password,
        // Legacy accounts may not yet have an authVersion field.
        $or: [{ authVersion: req.session.authVersion }, ...(req.session.authVersion === 0 ? [{ authVersion: { $exists: false } }] : [])]
    }, await bcrypt.hash(nextPassword, 10), res);
    if (!changed) throw new ApiError(401, 'Authentication required');
    res.json(new ApiResponse(200, null, 'Password changed successfully'));
});
