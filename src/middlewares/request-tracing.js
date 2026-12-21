import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { log, requestContext } from '../utils/logger.js';

const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function traceRequest(req, res, next) {
    const suppliedId = req.get('X-Request-Id');
    const requestId = suppliedId && uuidPattern.test(suppliedId) ? suppliedId : randomUUID();
    const started = performance.now();
    res.set('X-Request-Id', requestId);

    function report(event) {
        const template = routeTemplate(req, res);
        const status = event === 'http.completed' ? res.statusCode : undefined;
        log(status >= 500 ? 'error' : 'debug', event, {
            requestId,
            method: req.method,
            route: template,
            status,
            duration: Math.round(performance.now() - started),
        });
    }

    res.once('finish', () => report('http.completed'));
    res.once('close', () => {
        if (!res.writableFinished) report('http.aborted');
    });
    requestContext.run({ requestId }, next);
}

// The route's template (never the raw URL): /api/users/me/orders/:orderId.
export function routeTemplate(req, res) {
    const route = req.route?.path;
    return typeof route === 'string' ? (res.locals.routePrefix || '') + route : res.locals.routePrefix || 'unmatched';
}

export function routePrefix(prefix) {
    return (req, res, next) => {
        res.locals.routePrefix = prefix;
        next();
    };
}
