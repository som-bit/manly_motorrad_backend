import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import productRoutes from './routes/product_routes/product.routes.js';
import userRoutes from './routes/user_routes/user.routes.js';
import siteContentRoutes from './routes/site-content.routes.js';
import storeSettingsRoutes from './routes/store-settings.routes.js';
import catalogRoutes from './routes/catalog_routes/catalog.routes.js';
import { categoryRoutes, collectionRoutes } from './routes/catalog_routes/catalog-browse.routes.js';
import ownerDashboardRoutes from './routes/owner-dashboard.routes.js';
import guestCartRoutes, { checkoutRoutes } from './routes/guest-cart.routes.js';
import razorpayWebhookRoutes from './routes/razorpay-webhook.routes.js';
import whatsappWebhookRoutes from './routes/whatsapp-webhook.routes.js';
import healthRoutes from './routes/health.routes.js';
import { requestTimeout } from './middlewares/request-timeout.js';
import { apiGate } from './middlewares/api-gate.js';
import { traceRequest, routePrefix, routeTemplate } from './middlewares/request-tracing.js';
import { ApiError, errorBody } from './utils/api_error.js';
import { errorKind, log } from './utils/logger.js';
import { isMongoError, mongoErrorFields, mongoErrorResponse } from './utils/mongo-errors.js';
import { routeMethods } from './utils/api-routes.js';
import { createMailer } from './container.js';
import { reportError } from './services/observability/error-reporting.service.js';
import { config } from './config.js';

const app = express();
app.disable('x-powered-by');
// Paths match exactly: /api/Catalog/Products is not /api/catalog/products. Every
// router is created with { caseSensitive: true } as well; tests enforce it.
app.set('case sensitive routing', true);
// Query values are strings or arrays of strings only: ?a[$ne]=1 stays the literal key 'a[$ne]'.
app.set('query parser', 'simple');
const apiDocs = config().swagger
    ? (await import('./routes/api-docs.routes.js')).default : null;
const recoveryMailer = createMailer();
if (recoveryMailer) app.locals.recoveryMailer = recoveryMailer;
// Trust only explicitly configured proxy hops or addresses.
if (config().trustProxy) app.set('trust proxy', config().trustProxy);

app.use(traceRequest);
// A request that has not begun answering in 30 s gets a clean 503 instead of a proxy 502.
app.use(requestTimeout(30_000));
app.use((req, res, next) => {
    res.set({
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        // JSON and images only; the API docs page sets its own policy.
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
    });
    if (config().production) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
});
app.use(cors((req, callback) => {
    // Preserve the Milestone 1 public catalogue CORS contract independently of auth.
    const isCatalogue = /^\/api\/catalog\/products(?:\/|$)/.test(req.path);
    const allowList = allowed => (origin, done) => done(null, !!origin && allowed.includes(origin));
    callback(null, {
        origin: isCatalogue ? (config().catalogueOrigins ? allowList(config().catalogueOrigins) : '*') : allowList(config().storefrontOrigins),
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
mountApi('/api/webhooks/whatsapp', whatsappWebhookRoutes);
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
mountApi('/api/health', healthRoutes);
mountApi('/api/store-settings', storeSettingsRoutes);
mountApi('/api/site-content', siteContentRoutes);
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

    const reportContext = status => ({ requestId: res.get('X-Request-Id'), method: req.method, route: routeTemplate(req, res), status });
    if (err instanceof ApiError) {
        if (err.statusCode >= 500) reportError(err, reportContext(err.statusCode));
        return res.status(err.statusCode).json(errorBody(err.message, err.errors || []));
    }

    const database = mongoErrorResponse(err);
    if (database) {
        const { status, message } = database;
        log('error', 'db.request_failed', { status, ...mongoErrorFields(err) });
        if (status >= 500) reportError(err, reportContext(status));
        res.set('Cache-Control', 'no-store');
        return res.status(status).json(errorBody(message));
    }

    reportError(err, reportContext(500));
    log('error', 'http.unhandled_error', isMongoError(err) ? mongoErrorFields(err) : { kind: errorKind(err) });
    return res.status(500).json(errorBody('Internal server error'));
});

export { app };
