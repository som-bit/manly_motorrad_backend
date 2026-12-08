import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import productRoutes from './routes/product_routes/product.routes.js';
import userRoutes from './routes/user_routes/user.routes.js';
import storeSettingsRoutes from './routes/store-settings.routes.js';
import catalogRoutes from './routes/catalog_routes/catalog.routes.js';
import { categoryRoutes, collectionRoutes } from './routes/catalog_routes/catalog-browse.routes.js';
import ownerDashboardRoutes from './routes/owner-dashboard.routes.js';
import guestCartRoutes, { checkoutRoutes } from './routes/guest-cart.routes.js';
import razorpayWebhookRoutes from './routes/razorpay-webhook.routes.js';
import { apiGate } from './middlewares/api-gate.js';
import { traceRequest, routePrefix } from './middlewares/request-tracing.js';
import { ApiError } from './utils/api_error.js';
import { errorKind, log } from './utils/logger.js';
import { isMongoError, mongoErrorFields, mongoErrorResponse } from './utils/mongo-errors.js';
import { routeMethods } from './utils/api-routes.js';
import { createEnvironmentMailAdapter } from './utils/recovery-delivery.js';
import { createLocalMailAdapter } from './utils/recovery-mail.js';

const app = express();
app.disable('x-powered-by');
// Paths match exactly: /api/Catalog/Products is not /api/catalog/products. Every
// router is created with { caseSensitive: true } as well; tests enforce it.
app.set('case sensitive routing', true);
// Query values are strings or arrays of strings only: ?a[$ne]=1 stays the literal key 'a[$ne]'.
app.set('query parser', 'simple');
const apiDocs = process.env.NODE_ENV !== 'production' && process.env.ENABLE_SWAGGER === '1'
    ? (await import('./routes/api-docs.routes.js')).default : null;
if (process.env.AUTH_MAIL_MODE === 'smtp') app.locals.recoveryMailer = createEnvironmentMailAdapter();
// Trust only explicitly configured proxy hops or addresses.
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);
if (process.env.AUTH_MAIL_MODE === 'local' && process.env.NODE_ENV !== 'production') {
    app.locals.recoveryMailer = createLocalMailAdapter();
}

app.use(traceRequest);
app.use((req, res, next) => {
    res.set({
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        // JSON and images only; the API docs page sets its own policy.
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
    });
    if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
});
app.use(cors((req, callback) => {
    // Preserve the Milestone 1 public catalogue CORS contract independently of auth.
    const isCatalogue = /^\/api\/catalog\/products(?:\/|$)/.test(req.path);
    callback(null, {
        origin: isCatalogue ? process.env.CORS_ORIGIN : (origin, done) => {
            const allowed = (process.env.STOREFRONT_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
            done(null, !!origin && allowed.includes(origin));
        },
        credentials: true,
        exposedHeaders: ['X-Request-Id']
    });
}));

// Every /api router is mounted through mountApi so the gate can answer
// unknown paths with 404 (and wrong methods with 405) before authentication.
export const apiMounts = [];
function mountApi(prefix, router) {
    apiMounts.push([prefix, router]);
    app.use(prefix, routePrefix(prefix), router);
}

mountApi('/api/webhooks/razorpay', razorpayWebhookRoutes);
app.use(cookieParser());
app.use('/api', apiGate(!!apiDocs, path => routeMethods(apiMounts, path)));
app.use(express.json({ limit: '16kb' }));

app.get('/healthz', (req, res) => res.set('Cache-Control', 'no-store').json({ status: 'ok' }));
app.get('/readyz', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        if (mongoose.connection.readyState !== 1) return res.status(503).json({ status: 'unavailable' });
        await mongoose.connection.db.command({ ping: 1 }, { timeoutMS: 2000 });
        return res.json({ status: 'ready' });
    } catch {
        return res.status(503).json({ status: 'unavailable' });
    }
});
if (apiDocs) mountApi('/api/docs', apiDocs);
mountApi('/api/owner', ownerDashboardRoutes);
mountApi('/api/store-settings', storeSettingsRoutes);
mountApi('/api/users', userRoutes);
mountApi('/api/cart', guestCartRoutes);
mountApi('/api/checkout', checkoutRoutes);
mountApi('/api/products', productRoutes);
mountApi('/api/catalog/products', catalogRoutes);
mountApi('/api/catalog/categories', categoryRoutes);
mountApi('/api/catalog/collections', collectionRoutes);

// Anything no route answered, inside or outside /api, is a JSON 404.
app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next(new ApiError(404, 'Not found'));
});

app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed') err = new ApiError(400, 'Invalid JSON');
    if (err.type === 'entity.too.large') err = new ApiError(413, 'Request body is too large');

    if (err instanceof ApiError) {
        return res.status(err.statusCode).json({
            success: false,
            message: err.message,
            errors: err.errors || [],
        });
    }

    const database = mongoErrorResponse(err);
    if (database) {
        const { status, message } = database;
        log('error', 'db.request_failed', { status, ...mongoErrorFields(err) });
        res.set('Cache-Control', 'no-store');
        return res.status(status).json({ success: false, message, errors: [] });
    }

    log('error', 'http.unhandled_error', isMongoError(err) ? mongoErrorFields(err) : { kind: errorKind(err) });
    return res.status(500).json({
        success: false,
        message: 'Internal server error',
        errors: [],
    });
});

export { app };
