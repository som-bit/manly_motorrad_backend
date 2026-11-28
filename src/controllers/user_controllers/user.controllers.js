import bcrypt from 'bcrypt';
import { User } from '../../models/user.model.js';
import { Session } from '../../models/session.model.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { publicUser, startSession, cookieName, clearSessionCookie, hashSecret, randomSecret } from '../../utils/auth-session.js';
import { recoveryConfig } from '../../utils/recovery-mail.js';

function invalid(field, message) {
    throw new ApiError(400, 'Invalid request', [{ field, message }]);
}
function body(req, allowed, required = []) {
    const value = req.body;
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('body', 'Must be a JSON object');
    for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(key, 'Unsupported field');
    for (const key of required) {
        if (typeof value[key] !== 'string' || !value[key].trim()) invalid(key, 'Required nonempty string');
    }
    return value;
}
function text(value, field, max) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max) invalid(field, `Must be a nonempty string of at most ${max} characters`);
    return value.trim();
}
function email(value) {
    const result = text(value, 'email', 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) invalid('email', 'Must be a valid email address');
    return result;
}
function password(value) {
    if (typeof value !== 'string' || [...value].length < 8 || Buffer.byteLength(value, 'utf8') > 72) {
        invalid('password', 'Must contain at least 8 characters and at most 72 UTF-8 bytes');
    }
    return value;
}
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
    const b = body(req, ['fullname', 'phone', 'address']);
    if (!Object.keys(b).length) invalid('body', 'At least one profile field is required');
    const updates = {};
    if (b.fullname !== undefined) updates.fullname = text(b.fullname, 'fullname', 200);
    for (const field of ['phone', 'address']) if (b[field] !== undefined) updates[field] = optional(b[field], field);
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
    const user = await User.findOneAndUpdate({ resetTokenHash: hashSecret(b.token), resetTokenExpiresAt: { $gt: new Date() } }, {
        $set: { password: hashedPassword }, $inc: { authVersion: 1 },
        $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1, refreashtoken: 1 }
    });
    if (!user) throw new ApiError(400, 'Invalid or expired reset token');
    await Session.deleteMany({ user: user._id });
    clearSessionCookie(res);
    res.json(new ApiResponse(200, null, 'Password reset successful'));
});
