import { ApiError } from '../../utils/api_error.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { AuthRateLimit } from '../../models/auth-rate-limit.model.js';
import { hashSecret } from '../../utils/auth-session.js';
import { log } from '../../utils/logger.js';
import { config } from '../../config.js';

const mutationChecked = Symbol('mutationChecked');

export function browserMutation(req, res, next) {
    res.set('Cache-Control', 'no-store');
    if (req[mutationChecked] || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origins = config().storefrontOrigins;
    if (!req.get('Origin') || !origins.includes(req.get('Origin'))) {
        log('debug', 'security.csrf_rejected', { method: req.method, reason: 'origin_not_allowed' });
        return next(new ApiError(403, 'Request origin is not allowed'));
    }
    if (req.get('X-Requested-With') !== 'manly-storefront') {
        log('debug', 'security.csrf_rejected', { method: req.method, reason: 'missing_header' });
        return next(new ApiError(403, 'Required request header is missing'));
    }
    req[mutationChecked] = true;
    next();
}

export function jsonBody(req, res, next) {
    // Bodyless logout is valid; every endpoint with fields must send JSON.
    if (!req.is('application/json')) return next(new ApiError(415, 'Content-Type must be application/json'));
    next();
}

export function rateLimit(scope, max, windowMs) {
    return asyncHandler(async (req, res, next) => {
        const bucket = Math.floor(Date.now() / windowMs);
        const _id = hashSecret(`${scope}:${req.ip}:${bucket}`);
        const update = { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((bucket + 1) * windowMs) } };
        let entry;
        try {
            entry = await AuthRateLimit.findOneAndUpdate({ _id }, update, { upsert: true, returnDocument: 'after' });
        } catch (error) {
            if (error.code !== 11000) throw error;
            entry = await AuthRateLimit.findOneAndUpdate({ _id }, { $inc: { count: 1 } }, { returnDocument: 'after' });
        }
        if (entry.count > max) {
            res.set('Retry-After', String(Math.ceil(((bucket + 1) * windowMs - Date.now()) / 1000)));
            throw new ApiError(429, 'Too many requests');
        }
        next();
    });
}

// Applies limiter only to requests whose JSON body carries a couponCode, so
// guessing private codes is slow while ordinary quotes stay unaffected.
export function couponAttemptLimit(max = 20, windowMs = 10 * 60_000) {
    const limiter = rateLimit('coupon-attempt', max, windowMs);
    return (req, res, next) => {
        if (req.body && typeof req.body === 'object' && req.body.couponCode !== undefined && req.body.couponCode !== null) {
            return limiter(req, res, next);
        }
        next();
    };
}
