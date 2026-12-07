import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import productRoutes from './routes/product_routes/product.routes.js';
import categoriesRoutes from './routes/categories_routes/categories.routes.js';
import userRoutes from './routes/user_routes/user.routes.js';
import storeSettingsRoutes from './routes/store-settings.routes.js';
import catalogRoutes from './routes/catalog_routes/catalog.routes.js';
import ownerDashboardRoutes from './routes/owner-dashboard.routes.js';
import guestCartRoutes from './routes/guest-cart.routes.js';
import { razorpayWebhook } from './controllers/razorpay-webhook.controller.js';
import { apiGate } from './middlewares/api-gate.js';
import { traceRequest, routePrefix } from './middlewares/request-tracing.js';
import { ApiError } from './utils/api_error.js';
import { errorKind, log } from './utils/logger.js';
import { createEnvironmentMailAdapter } from './utils/recovery-delivery.js';
import { createLocalMailAdapter } from './utils/recovery-mail.js';

const app = express();
app.disable('x-powered-by');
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
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    });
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

app.post(/^\/api\/webhooks\/razorpay$/, routePrefix('/api/webhooks/razorpay'),
    (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    express.raw({ type: 'application/json', limit: '64kb' }), razorpayWebhook);
app.use(cookieParser());
app.use('/api', apiGate(!!apiDocs));
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ extended: true, limit: '16kb' }));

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
if (apiDocs) app.use('/api/docs', routePrefix('/api/docs'), apiDocs);
app.use('/api/owner', routePrefix('/api/owner'), ownerDashboardRoutes);
app.use('/api/store-settings', routePrefix('/api/store-settings'), storeSettingsRoutes);
app.use('/api/users', routePrefix('/api/users'), userRoutes);
app.use('/api/cart', routePrefix('/api/cart'), guestCartRoutes);
app.use('/api/products', routePrefix('/api/products'), productRoutes);
app.use('/api/categories', routePrefix('/api/categories'), categoriesRoutes);
app.use('/api/catalog/products', routePrefix('/api/catalog/products'), catalogRoutes);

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

    log('error', 'http.unhandled_error', { kind: errorKind(err) });
    return res.status(500).json({
        success: false,
        message: 'Internal server error',
        errors: [],
    });
});

export { app };
