import express from "express"
import cors from "cors"
import cookieParser from "cookie-parser"
import mongoose from 'mongoose';

import { createEnvironmentMailAdapter } from './utils/recovery-delivery.js';
import { createLocalMailAdapter } from './utils/recovery-mail.js';

const app = express()
if (process.env.AUTH_MAIL_MODE === 'smtp') app.locals.recoveryMailer = createEnvironmentMailAdapter();
// Set only to the known proxy hop/address; never trust arbitrary client X-Forwarded-For.
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);
if (process.env.AUTH_MAIL_MODE === 'local' && process.env.NODE_ENV !== 'production') {
    app.locals.recoveryMailer = createLocalMailAdapter();
}


// this is a middleware wherever we use the "USE" keyword from express
// it should be trated as a middleware
//CORS CROSS - ORIGIN ACCESS is a package that is used for security purpose 
// to define from what sources we will accept request, what sord of headers will we accept 
app.use(cors((req, callback) => {
    // Preserve the Milestone 1 public catalogue CORS contract independently of auth.
    const isCatalogue = /^\/api\/catalog\/products(?:\/|$)/.test(req.path);
    callback(null, {
        origin: isCatalogue ? process.env.CORS_ORIGIN : (origin, done) => {
            const allowed = (process.env.STOREFRONT_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
            done(null, !!origin && allowed.includes(origin));
        },
        credentials: true
    });
}));

// this middleware is for limiting the size of json
app.use(express.json({ limit: "16kb" }))

//this middleware is used to make the backend understand all sorts of url
app.use(express.urlencoded({ extended: true, limit: "16KB" }))

//this middleware is used to save static assets in public folder or our server
app.use(express.static("public"))

//to perform basic crud with cookies eg saving secure cookies in user browser
app.use(cookieParser())


import productRoutes from "../src/routes/product_routes/product.routes.js"
import categoriesRoutes from "../src/routes/categories_routes/categories.routes.js"
import userRoutes from "../src/routes/user_routes/user.routes.js"
import storeSettingsRoutes from './routes/store-settings.routes.js';
import catalogRoutes from "./routes/catalog_routes/catalog.routes.js"



// Routes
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
app.use('/api/store-settings', storeSettingsRoutes);
app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/catalog/products', catalogRoutes);



import { ApiError } from "../src/utils/api_error.js"

// global catch for errors
app.use((err, req, res, next) => {
    // Log the error to the console if needed (for debugging)
    if (err.type === 'entity.parse.failed') err = new ApiError(400, 'Invalid JSON');
    if (err.type === 'entity.too.large') err = new ApiError(413, 'Request body is too large');
    if (!(err instanceof ApiError)) console.error('Unhandled API error:', err.name);

    if (err instanceof ApiError) {
        // Customize the error response for ApiError
        return res.status(err.statusCode).json({
            success: false,
            message: err.message,
            errors: err.errors || [],
        });
    }

    // Default error handler for other errors
    res.status(500).json({
        success: false,
        message: "Internal server error",
        errors: [],
    });
});


export { app }
