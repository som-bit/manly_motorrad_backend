// Layer rules: routes -> controllers -> services -> models (see CLAUDE.md).
// Every rule is an error: `npm run arch` fails on any violation.

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
    forbidden: [
        {
            name: 'no-circular',
            severity: 'error',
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
            from: { path: '^src/controllers/' },
            to: { path: ['^src/models/', '^node_modules/mongoose/'] }
        },
        {
            name: 'services-no-http',
            comment: 'Services are plain async functions: no express, no controllers.',
            severity: 'error',
            from: { path: '^src/services/' },
            to: { path: ['^src/controllers/', '^src/routes/', '^node_modules/express/'] }
        },
        {
            name: 'providers-only-via-container',
            comment: 'Razorpay, mail, shipping and similar providers are chosen in src/container.js; nothing else imports a provider file.',
            severity: 'error',
            from: { pathNot: ['^src/container\\.js$', '^src/services/[^/]+/providers/'] },
            to: { path: '^src/services/[^/]+/providers/' }
        },
        {
            name: 'providers-no-http',
            comment: 'Providers talk to outside systems; they know nothing of HTTP layers.',
            severity: 'error',
            from: { path: '^src/services/[^/]+/providers/' },
            to: { path: ['^src/controllers/', '^src/routes/', '^src/middlewares/', '^node_modules/express/'] }
        },
        {
            name: 'utils-stay-pure',
            comment: 'Utils are pure helpers: no services, controllers, routes, middlewares or providers. (Reading a model enum is allowed.)',
            severity: 'error',
            from: { path: '^src/utils/' },
            to: { path: ['^src/services/', '^src/controllers/', '^src/routes/', '^src/middlewares/'] }
        },
        {
            name: 'middlewares-no-handlers',
            comment: 'Middlewares do not call controllers or routes.',
            severity: 'error',
            from: { path: '^src/middlewares/' },
            to: { path: ['^src/controllers/', '^src/routes/'] }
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
