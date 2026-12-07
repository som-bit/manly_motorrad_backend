// Route table for the /api routers, read from their Express 4 route layers so
// it always matches what is actually registered. mounts is [prefix, router][].

function routerPath(mounts, path) {
    const lower = path.toLowerCase();
    const matches = [];
    for (const [prefix, router] of mounts) {
        const base = prefix.toLowerCase();
        if (lower !== base && !lower.startsWith(base + '/')) continue;
        matches.push([router, path.slice(prefix.length) || '/']);
    }
    return matches;
}

// Methods the registered routes accept for this path. Empty when no route
// matches. GET routes also answer HEAD, as Express does.
export function routeMethods(mounts, path) {
    const methods = new Set();
    for (const [router, rest] of routerPath(mounts, path)) {
        for (const layer of router.stack) {
            if (!layer.route || !layer.regexp.test(rest)) continue;
            for (const method of Object.keys(layer.route.methods)) {
                methods.add(method === '_all' ? '*' : method.toUpperCase());
            }
        }
    }
    if (methods.has('GET')) methods.add('HEAD');
    return methods;
}

// Every registered route as an OpenAPI-style template: /api/users/me/orders/{orderId}.
export function listRoutes(mounts) {
    const routes = [];
    for (const [prefix, router] of mounts) {
        for (const layer of router.stack) {
            if (!layer.route || typeof layer.route.path !== 'string') continue;
            const suffix = layer.route.path === '/' ? '' : layer.route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
            for (const method of Object.keys(layer.route.methods)) routes.push({ method, path: prefix + suffix });
        }
    }
    return routes;
}
