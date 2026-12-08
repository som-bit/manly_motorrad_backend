// Layer rules: routes -> controllers -> services -> models (see CLAUDE.md).
// A rule is 'error' for the paths of every domain already moved into
// src/services/<domain>/ (the strict lists) and 'warn' everywhere else.
const strict = {
    controllers: [
        // owner
        'src/controllers/owner-dashboard.controller.js',
        'src/controllers/store-settings.controller.js',
        'src/controllers/owner-coupons.controller.js',
        'src/controllers/owner-inventory.controller.js',
        'src/controllers/owner-instagram.controller.js',
        // catalog
        'src/controllers/catalog_controllers/catalog.controllers.js',
        'src/controllers/catalog_controllers/catalog-browse.controller.js',
        'src/controllers/catalog_controllers/catalog-publish.controller.js',
        'src/controllers/product_controllers/product.controllers.js',
        'src/controllers/owner-catalog.controller.js',
        'src/controllers/owner-products.controller.js',
        // cart
        'src/controllers/guest-cart.controller.js',
        // orders
        'src/controllers/owner-orders.controller.js',
        'src/controllers/user_controllers/customer-orders.controller.js',
        // invoices
        'src/controllers/invoices.controller.js',
        // accounts
        'src/controllers/user_controllers/user.controllers.js',
        'src/controllers/user_controllers/customer-collections.controller.js',
        // after-sales
        'src/controllers/after-sales.controller.js',
        'src/controllers/catalog_controllers/product-reviews.controller.js',
        // custom-orders
        'src/controllers/owner-custom-orders.controller.js',
        'src/controllers/owner-enquiries.controller.js',
        'src/controllers/user_controllers/customer-custom-orders.controller.js',
        'src/controllers/user_controllers/customer-enquiries.controller.js',
        // payments
        'src/controllers/razorpay-webhook.controller.js'
    ],
    services: ['src/services/owner/', 'src/services/catalog/', 'src/services/cart/', 'src/services/shipping/', 'src/services/orders/', 'src/services/invoices/', 'src/services/accounts/', 'src/services/after-sales/', 'src/services/custom-orders/', 'src/services/checkout/', 'src/services/payments/']
};

const anyOf = paths => `^(${paths.map(path => path.replace(/[.]/g, '\\.')).join('|')})`;
const dataAccess = ['^src/models/', '^node_modules/mongoose/'];
const http = ['^src/controllers/', '^src/routes/', '^node_modules/express/'];

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
    forbidden: [
        {
            name: 'no-circular',
            severity: 'warn',
            from: {},
            to: { circular: true }
        },
        {
            name: 'routes-only-wire',
            comment: 'Routes wire paths, middleware and controllers; no models or services.',
            severity: 'error',
            from: { path: '^src/routes/' },
            to: { path: '^src/(models|services)/' }
        },
        {
            name: 'controllers-no-data-access',
            comment: 'Controllers validate and call a service; queries live in services.',
            severity: 'error',
            from: { path: anyOf(strict.controllers) },
            to: { path: dataAccess }
        },
        {
            name: 'controllers-no-data-access-pending',
            comment: 'Same rule for controllers whose domain has not moved yet.',
            severity: 'warn',
            from: { path: '^src/controllers/', pathNot: anyOf(strict.controllers) },
            to: { path: dataAccess }
        },
        {
            name: 'services-no-http',
            comment: 'Services are plain async functions: no express, no controllers.',
            severity: 'error',
            from: { path: anyOf(strict.services) },
            to: { path: http }
        },
        {
            name: 'services-no-http-pending',
            severity: 'warn',
            from: { path: '^src/services/', pathNot: anyOf(strict.services) },
            to: { path: http }
        },
        {
            name: 'models-no-services',
            comment: 'Models hold schema, indexes and enums only.',
            severity: 'error',
            from: { path: '^src/models/' },
            to: { path: '^src/(services|controllers|routes)/' }
        }
    ],
    options: {
        doNotFollow: { path: 'node_modules' },
        moduleSystems: ['es6'],
        exclude: { path: '^(tests|scripts)/' }
    }
};
