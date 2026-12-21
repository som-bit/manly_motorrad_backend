import { authenticate } from './authentication_middleware/authentication.middleware.js';
import { browserMutation } from './authentication_middleware/browser-security.middleware.js';
import { log } from '../utils/logger.js';
import { ApiError } from '../utils/api_error.js';

const publicReads = [
    ['catalog_products', /^\/catalog\/products\/?$/],
    ['catalog_product', /^\/catalog\/products\/[^/]+\/?$/],
    ['catalog_image', /^\/catalog\/products\/[^/]+\/image\/?$/],
    ['catalog_gallery_image', /^\/catalog\/products\/[^/]+\/images\/[^/]+\/?$/],
    ['catalog_categories', /^\/catalog\/categories\/?$/],
    ['catalog_collections', /^\/catalog\/collections\/?$/],
    ['catalog_collection', /^\/catalog\/collections\/[^/]+\/?$/],
    ['catalog_reviews', /^\/catalog\/products\/[^/]+\/reviews\/?$/],
    ['store_settings', /^\/store-settings\/?$/],
    ['health', /^\/health\/?$/],
    ['site_content', /^\/site-content\/?$/],
    ['guest_cart', /^\/cart\/?$/],
    ['checkout_serviceability', /^\/checkout\/serviceability\/?$/],
    ['checkout_offers', /^\/checkout\/offers\/?$/]
];

const publicPosts = [
    ['register', /^\/users\/register\/?$/],
    ['login', /^\/users\/login\/?$/],
    ['logout', /^\/users\/logout\/?$/],
    ['forgot_password', /^\/users\/forgot-password\/?$/],
    ['reset_password', /^\/users\/reset-password\/?$/],
    ['guest_cart_quote', /^\/cart\/quote\/?$/]
];

// Guest cart writes need no session but still pass the browser CSRF check.
const guestCartItem = ['guest_cart_item', /^\/cart\/[^/]+\/?$/];
const publicMutations = { POST: publicPosts, PUT: [guestCartItem], DELETE: [guestCartItem] };

const docsReads = [
    ['swagger_docs', /^\/docs(?:\/(?:openapi\.json|swagger-ui\.css|swagger-ui-bundle\.js|init\.js))?\/?$/]
];

// routeMethods(path) returns the methods registered for a full /api path. The
// gate answers unknown paths with 404 and other methods with 405 before any
// authentication or CSRF check, so guests see the same status as owners.
export function apiGate(docsEnabled, routeMethods = null) {
    const readRules = docsEnabled ? [...publicReads, ...docsReads] : publicReads;

    return (req, res, next) => {
        const method = req.method;
        if (routeMethods) {
            const allowed = routeMethods(req.baseUrl + req.path);
            if (!allowed.size) {
                res.set('Cache-Control', 'no-store');
                log('debug', 'security.gate_route_not_found', { method });
                return next(new ApiError(404, 'Not found'));
            }
            if (method !== 'OPTIONS' && !allowed.has(method) && !allowed.has('*')) {
                res.set({ 'Cache-Control': 'no-store', Allow: [...allowed].sort().join(', ') });
                log('debug', 'security.gate_method_not_allowed', { method });
                return next(new ApiError(405, 'Method not allowed'));
            }
        }
        const isRead = method === 'GET' || method === 'HEAD';
        const rules = isRead ? readRules : publicMutations[method] ?? [];

        function checkAccess(error) {
            if (error) return next(error);
            const path = req.path;
            const rule = rules.find(([, pattern]) => pattern.test(path));
            if (rule) {
                log('debug', 'security.gate_public_allowed', { method, matchedRule: rule[0] });
                return next();
            }
            log('debug', 'security.gate_auth_required', { method, matchedPrefix: '/api' });
            return authenticate(req, res, next);
        }

        // CORS answers eligible preflights before the gate. OPTIONS that reach it
        // still require authentication; neither OPTIONS nor reads need CSRF headers.
        if (isRead || method === 'OPTIONS') return checkAccess();
        return browserMutation(req, res, checkAccess);
    };
}
