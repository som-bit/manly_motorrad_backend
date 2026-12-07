import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage();

export function debugEnabled() {
    return process.env.NODE_ENV !== 'production' && process.env.MANLY_DEBUG === '1';
}

function formatLocal(record) {
    const { time, level, event, requestId, method, route, status, durationMs,
        collection, operation, service: _service, ...details } = record;

    let message = event;
    if (event === 'http.completed' || event === 'http.aborted') {
        message = `HTTP  ${method} ${route} → ${status ?? 'aborted'}`;
    } else if (event === 'db.operation') {
        message = `DB    ${collection}.${operation}`;
    } else if (method) {
        message = `${event}  method=${method}`;
    }

    const duration = durationMs === undefined ? '' : `  ${durationMs} ms`;
    const metadata = Object.entries(details).map(([key, value]) => `  ${key}=${value}`).join('');
    const trace = requestId ? `  req=${requestId}` : '';
    return `${time.slice(11, 23)}Z  ${level.toUpperCase().padEnd(5)}  ${message}${duration}${metadata}${trace}`;
}

// Callers pass only safe metadata. Never log an Error object, raw URL, body, or query.
export function log(level, event, fields = {}) {
    if (level === 'debug' && !debugEnabled()) return;
    const requestId = requestContext.getStore()?.requestId;
    const record = {
        time: new Date().toISOString(),
        service: 'manly-api',
        level,
        event,
        ...(requestId && { requestId }),
        ...fields,
    };
    const pretty = process.env.NODE_ENV !== 'production' && process.env.MANLY_LOG_FORMAT !== 'json';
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
