import { User } from '../../models/user.model.js';
import { Session } from '../../models/session.model.js';
import { ApiError } from '../../utils/api_error.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { cookieName, hashSecret, clearSessionCookie } from '../../utils/auth-session.js';

const authenticate = asyncHandler(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const token = req.cookies?.[cookieName];
    const session = typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)
        ? await Session.findOne({ tokenHash: hashSecret(token), expiresAt: { $gt: new Date() } }) : null;
    const user = session ? await User.findById(session.user).select('+authVersion') : null;
    if (!user || session.authVersion !== (user.authVersion ?? 0)) {
        clearSessionCookie(res);
        throw new ApiError(401, 'Authentication required');
    }
    req.user = user;
    req.session = session;
    next();
});

const authorize = (requireAdmin = true) => (req, res, next) => {
    if (!req.user) return next(new ApiError(401, 'Authentication required'));
    if (requireAdmin && req.user.isAdmin !== true) {
        return next(new ApiError(403, 'You do not have permission to perform this action'));
    }
    next();
};
export { authenticate, authorize };
