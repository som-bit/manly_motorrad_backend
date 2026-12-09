import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { app, apiMounts } from '../src/app.js';
import { listRoutes } from '../src/utils/api-routes.js';

const spec = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url), 'utf8'));
const methods = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];
const key = (method, path) => `${method.toUpperCase()} ${path}`;

// Documented routes registered on the app itself, outside the /api routers.
const appLevel = new Set(['GET /healthz', 'GET /readyz']);

const routes = listRoutes(apiMounts);
const registered = new Set(routes.map(({ method, path }) => key(method, path)));
const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item).filter(([method]) => methods.includes(method)).map(([method, operation]) => ({ path, method, operation })));

test('the OpenAPI document parses as OpenAPI 3.0', () => {
    assert.match(spec.openapi, /^3\.0\.\d+$/);
    assert.ok(routes.length > 40, 'the route table was read from the mounted routers');
});

test('every registered /api route is documented', () => {
    const missing = [...registered].filter(route => {
        const [method, path] = route.split(' ');
        return !spec.paths[path]?.[method.toLowerCase()];
    });
    assert.deepEqual(missing, [], 'add these routes to docs/openapi.json');
});

test('every documented operation is a registered route', () => {
    const stale = operations.map(({ method, path }) => key(method, path))
        .filter(route => !registered.has(route) && !appLevel.has(route));
    assert.deepEqual(stale, [], 'these documented operations have no route');
});

test('routing is case-sensitive in the app and every mounted router', () => {
    assert.equal(app.enabled('case sensitive routing'), true);
    for (const [prefix, router] of apiMounts) {
        assert.equal(router.caseSensitive, true, `${prefix} router must be created with { caseSensitive: true }`);
    }
});

test('retired legacy owner routes stay unregistered', () => {
    for (const route of ['GET /api/products/all', 'POST /api/products/create', 'GET /api/products/test',
        'POST /api/categories/create', 'DELETE /api/categories/delete/{id}']) {
        assert.equal(registered.has(route), false, `${route} was retired`);
    }
});

test('every path parameter is declared and every reference resolves', () => {
    for (const { path, method, operation } of operations) {
        const declared = new Set((operation.parameters ?? []).filter(p => p.in === 'path').map(p => p.name));
        for (const [, name] of path.matchAll(/\{([^}]+)\}/g)) {
            assert.ok(declared.has(name), `${key(method, path)} does not declare path parameter ${name}`);
        }
    }
    const text = JSON.stringify(spec);
    for (const [, section, name] of text.matchAll(/"\$ref":"#\/components\/([^/]+)\/([^"]+)"/g)) {
        assert.ok(spec.components[section]?.[name], `unresolved reference #/components/${section}/${name}`);
    }
});

test('every /api operation documents 404 and every response carries X-Request-Id', () => {
    const resolve = response => response.$ref
        ? spec.components.responses[response.$ref.split('/').pop()] : response;
    for (const { path, method, operation } of operations) {
        if (path.startsWith('/api/')) assert.ok(operation.responses['404'], `${key(method, path)} has no 404 response`);
        for (const [status, response] of Object.entries(operation.responses)) {
            assert.ok(resolve(response).headers?.['X-Request-Id'], `${key(method, path)} ${status} lacks X-Request-Id`);
        }
    }
});
