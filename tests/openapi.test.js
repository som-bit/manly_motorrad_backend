import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apiMounts } from '../src/app.js';
import { listRoutes } from '../src/utils/api-routes.js';

const spec = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url), 'utf8'));
const methods = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];
const key = (method, path) => `${method.toUpperCase()} ${path}`;

// Legacy owner routes predating the documented contract. They stay mounted
// for older clients until you decide to document or retire them. Remove an
// entry here when its route is documented or deleted.
const legacyUndocumented = new Set([
    'GET /api/products/all',
    'POST /api/products/create',
    'GET /api/products/test',
    'POST /api/categories/create',
    'DELETE /api/categories/delete/{id}'
]);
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
        return !legacyUndocumented.has(route) && !spec.paths[path]?.[method.toLowerCase()];
    });
    assert.deepEqual(missing, [], 'add these routes to docs/openapi.json');
});

test('every documented operation is a registered route', () => {
    const stale = operations.map(({ method, path }) => key(method, path))
        .filter(route => !registered.has(route) && !appLevel.has(route));
    assert.deepEqual(stale, [], 'these documented operations have no route');
});

test('the legacy allow-list only names routes that are still registered and undocumented', () => {
    for (const route of legacyUndocumented) {
        assert.ok(registered.has(route), `${route} is no longer registered; remove it from the allow-list`);
        const [method, path] = route.split(' ');
        assert.equal(spec.paths[path]?.[method.toLowerCase()], undefined, `${route} is now documented; remove it from the allow-list`);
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
