import { User } from '../../models/user.model.js';
import { Session } from '../../models/session.model.js';
import { ApiError } from '../../utils/api_error.js';
import { log } from '../../utils/logger.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { cookieName, hashSecret, clearSessionCookie } from '../../utils/auth-session.js';

const authenticate = asyncHandler(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.user && req.session) return next();
    const token = req.cookies?.[cookieName];
    const session = typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)
        ? await Session.findOne({ tokenHash: hashSecret(token), expiresAt: { $gt: new Date() } }) : null;
    const user = session ? await User.findById(session.user).select('+authVersion') : null;
    if (!user || session.authVersion !== (user.authVersion ?? 0)) {
        log('debug', 'auth.session_denied');
        clearSessionCookie(res);
        throw new ApiError(401, 'Authentication required');
    }
    log('debug', 'auth.session_accepted', { role: user.isAdmin ? 'owner' : 'customer' });
    req.user = user;
    req.session = session;
    next();
});

const authorize = (requireAdmin = true) => (req, res, next) => {
    if (!req.user) return next(new ApiError(401, 'Authentication required'));
    if (requireAdmin && req.user.isAdmin !== true) {
        log('debug', 'auth.owner_access_denied');
        return next(new ApiError(403, 'You do not have permission to perform this action'));
    }
    next();
};
const requireCustomer = (req, res, next) => {
    if (!req.user) return next(new ApiError(401, 'Authentication required'));
    if (req.user.isAdmin === true) {
        log('debug', 'auth.customer_access_denied');
        return next(new ApiError(403, 'Customer account required'));
    }
    next();
};

export { authenticate, authorize, requireCustomer };
