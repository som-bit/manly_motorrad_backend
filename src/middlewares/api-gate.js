import { authenticate } from './authentication_middleware/authentication.middleware.js';
import { browserMutation } from './authentication_middleware/browser-security.middleware.js';
import { log } from '../utils/logger.js';

const publicReads = [
    ['catalog_products', /^\/catalog\/products\/?$/],
    ['catalog_product', /^\/catalog\/products\/[^/]+\/?$/],
    ['catalog_image', /^\/catalog\/products\/[^/]+\/image\/?$/],
    ['catalog_reviews', /^\/catalog\/products\/[^/]+\/reviews\/?$/],
    ['store_settings', /^\/store-settings\/?$/],
    ['guest_cart', /^\/cart\/?$/]
];

const publicPosts = [
    ['register', /^\/users\/register\/?$/],
    ['login', /^\/users\/login\/?$/],
    ['logout', /^\/users\/logout\/?$/],
    ['forgot_password', /^\/users\/forgot-password\/?$/],
    ['reset_password', /^\/users\/reset-password\/?$/]
];

// Guest cart writes need no session but still pass the browser CSRF check.
const guestCartItem = ['guest_cart_item', /^\/cart\/[^/]+\/?$/];
const publicMutations = { POST: publicPosts, PUT: [guestCartItem], DELETE: [guestCartItem] };

const docsReads = [
    ['swagger_docs', /^\/docs(?:\/(?:openapi\.json|swagger-ui\.css|swagger-ui-bundle\.js|init\.js))?\/?$/]
];

export function apiGate(docsEnabled) {
    const readRules = docsEnabled ? [...publicReads, ...docsReads] : publicReads;

    return (req, res, next) => {
        const method = req.method;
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
