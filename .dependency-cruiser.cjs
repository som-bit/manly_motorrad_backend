// Layer rules: routes -> controllers -> services -> models (see CLAUDE.md).
// Rules start at 'warn'; each domain move turns its own paths to 'error'.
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
            severity: 'warn',
            from: { path: '^src/routes/' },
            to: { path: '^src/(models|services)/' }
        },
        {
            name: 'controllers-no-data-access',
            comment: 'Controllers validate and call a service; queries live in services.',
            severity: 'warn',
            from: { path: '^src/controllers/' },
            to: { path: ['^src/models/', '^node_modules/mongoose/'] }
        },
        {
            name: 'services-no-http',
            comment: 'Services are plain async functions: no express, no controllers.',
            severity: 'warn',
            from: { path: '^src/services/' },
            to: { path: ['^src/controllers/', '^src/routes/', '^node_modules/express/'] }
        },
        {
            name: 'models-no-services',
            comment: 'Models hold schema, indexes and enums only.',
            severity: 'warn',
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
