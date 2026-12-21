import { AsyncLocalStorage } from 'node:async_hooks';
import { config, logLevels } from '../config.js';

export const requestContext = new AsyncLocalStorage();

export function debugEnabled() {
    return config().log.level === 'debug';
}

const enabled = level => logLevels.indexOf(level) >= logLevels.indexOf(config().log.level);

function formatLocal(record) {
    const { timestamp, level, event, requestId, method, route, status, duration,
        collection, operation, service: _service, ...details } = record;

    let message = event;
    if (event === 'http.completed' || event === 'http.aborted') {
        message = `HTTP  ${method} ${route} → ${status ?? 'aborted'}`;
    } else if (event === 'db.operation') {
        message = `DB    ${collection}.${operation}`;
    } else if (method) {
        message = `${event}  method=${method}`;
    }

    const took = duration === undefined ? '' : `  ${duration} ms`;
    const metadata = Object.entries(details).map(([key, value]) => `  ${key}=${value}`).join('');
    const trace = requestId ? `  req=${requestId}` : '';
    return `${timestamp.slice(11, 23)}Z  ${level.toUpperCase().padEnd(5)}  ${message}${took}${metadata}${trace}`;
}

// Callers pass only safe metadata. Never log an Error object, raw URL, body, or query.
export function log(level, event, fields = {}) {
    if (!enabled(level)) return;
    const requestId = requestContext.getStore()?.requestId;
    const record = {
        timestamp: new Date().toISOString(),
        service: 'manly-api',
        level,
        event,
        ...(requestId && { requestId }),
        ...fields,
    };
    const pretty = config().log.pretty;
    // Startup setup can emit many uncorrelated index operations. Keep the request trace readable.
    if (pretty && event === 'db.operation' && !record.requestId) return;
    const line = pretty ? formatLocal(record) : JSON.stringify(record);
    if (level === 'error' || level === 'warn') console.error(line);
    else console.log(line);
}

export function errorKind(error) {
    const name = error?.name;
    return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name)
        ? name : 'Error';
}
