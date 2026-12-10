import bcrypt from 'bcrypt';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { hashSecret, randomSecret } from '../../utils/auth-session.js';
import { endUserSessions } from './session.service.js';

const duplicate = () => new ApiError(409, 'Username or email already exists');
const recoveryUnavailable = () => new ApiError(503, 'Password recovery is temporarily unavailable');

// data: validated { username, fullname, email, password, isAdmin: false, phone?, address? }.
export async function registerCustomer(data) {
    if (await User.exists({ $or: [{ username: data.username }, { email: data.email }] })) throw duplicate();
    try {
        return await User.create(data);
    } catch (error) {
        if (error.code === 11000) throw duplicate();
        throw error;
    }
}

// Compares against a dummy hash when no account matches, so a missing
// account takes as long as a wrong password.
const dummyHash = bcrypt.hashSync('not-an-account-password', 10);
export async function verifyLogin(loginField, password) {
    const user = await User.findOne({ $or: [{ username: loginField }, { email: loginField }] }).select('+password +authVersion');
    const correct = await bcrypt.compare(password, user?.password || dummyHash);
    if (!user || !correct) throw new ApiError(401, 'Invalid username or password');
    return user;
}

// updates: validated profile fields.
export async function updateProfile(userId, updates) {
    const user = await User.findByIdAndUpdate(userId, { $set: updates }, { returnDocument: 'after', runValidators: true });
    if (!user) throw new ApiError(401, 'Authentication required');
    return user;
}

// recovery: { url, mailer } from the recovery settings. A reset email is
// queued whether or not the address has an account (deliver says which), so
// the answer never reveals one. A failed send withdraws the token.
export async function requestPasswordReset(address, recovery) {
    const token = randomSecret();
    const tokenHash = hashSecret(token);
    const user = await User.findOneAndUpdate({ email: address }, { $set: {
        resetTokenHash: tokenHash, resetTokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000)
    } });
    // Queue uniformly; a provider worker must suppress deliver=false jobs.
    recovery.url.hash = new URLSearchParams({ token }).toString();
    try {
        await recovery.mailer.sendPasswordReset({ to: address, url: recovery.url.toString(), deliver: !!user });
    } catch {
        if (user) await User.updateOne({ _id: user._id, resetTokenHash: tokenHash }, { $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1 } });
        throw recoveryUnavailable();
    }
}

// Compare-and-set prevents concurrent reset/change requests from overwriting
// a newer password. Every session of the account ends. Returns the account
// as it was, or null when the filter no longer matches.
async function replacePassword(filter, nextPassword) {
    const hashedPassword = await bcrypt.hash(nextPassword, 10);
    const user = await User.findOneAndUpdate(filter, {
        $set: { password: hashedPassword }, $inc: { authVersion: 1 },
        $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1, refreashtoken: 1 }
    });
    if (user) await endUserSessions(user._id);
    return user;
}

// token: 64 hex characters, checked by the caller.
export async function resetPassword(token, nextPassword) {
    const user = await replacePassword({ resetTokenHash: hashSecret(token), resetTokenExpiresAt: { $gt: new Date() } }, nextPassword);
    if (!user) throw new ApiError(400, 'Invalid or expired reset token');
}

// sessionAuthVersion: the authVersion of the session making the change.
export async function changePassword(userId, sessionAuthVersion, currentPassword, nextPassword) {
    const user = await User.findById(userId).select('+password +authVersion');
    if (!user || (user.authVersion ?? 0) !== sessionAuthVersion) throw new ApiError(401, 'Authentication required');
    if (!await bcrypt.compare(currentPassword, user.password)) throw new ApiError(401, 'Current password is incorrect');
    const changed = await replacePassword({ _id: user._id, password: user.password,
        // Legacy accounts may not yet have an authVersion field.
        $or: [{ authVersion: sessionAuthVersion }, ...(sessionAuthVersion === 0 ? [{ authVersion: { $exists: false } }] : [])]
    }, nextPassword);
    if (!changed) throw new ApiError(401, 'Authentication required');
}
