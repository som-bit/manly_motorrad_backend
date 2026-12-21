import { randomUUID } from 'node:crypto';
import { errorKind, log } from '../../../utils/logger.js';

// Reports errors to Sentry (or any Sentry-compatible server) with plain fetch
// and the envelope API: no SDK. The event is built from an allowlist, never
// from the error or the request, so it cannot carry personal data:
//   sent:   error type, stack frames (file, function, line), requestId, method,
//           route template, status, environment
//   never:  the error message (it can quote emails, phones or ids), URLs with
//           values, query strings, headers, cookies, bodies, user or IP
export function parseDsn(dsn) {
    try {
        const url = new URL(dsn);
        const projectId = url.pathname.split('/').filter(Boolean).pop();
        if (url.protocol !== 'https:' || !url.username || !projectId) return null;
        const prefix = url.pathname.split('/').filter(Boolean).slice(0, -1).join('/');
        return { key: url.username, endpoint: `https://${url.host}/${prefix ? `${prefix}/` : ''}api/${projectId}/envelope/` };
    } catch {
        return null;
    }
}

// "    at fn (/app/src/x.js:10:5)" -> { function, filename, lineno }; messages in the first line are dropped.
function frames(stack) {
    if (typeof stack !== 'string') return [];
    return stack.split('\n').map(line => /^\s*at (?:(.+?) \()?(.+?):(\d+):\d+\)?$/.exec(line)).filter(Boolean)
        .map(([, fn, filename, lineno]) => ({ function: fn ?? '<anonymous>', filename: filename.replace(/^file:\/\//, ''), lineno: Number(lineno) }))
        .reverse();
}

const safe = value => (typeof value === 'string' ? value.slice(0, 120).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[redacted]') : undefined);

// context: { requestId, method, route, status }
export function buildEvent(error, context = {}, environment = 'production') {
    return {
        event_id: randomUUID().replaceAll('-', ''),
        timestamp: new Date().toISOString(),
        platform: 'node',
        level: 'error',
        environment,
        exception: { values: [{ type: errorKind(error), value: 'redacted', stacktrace: { frames: frames(error?.stack) } }] },
        tags: Object.fromEntries(Object.entries({
            requestId: safe(context.requestId), method: safe(context.method), route: safe(context.route),
            status: context.status === undefined ? undefined : String(context.status)
        }).filter(([, value]) => value !== undefined))
    };
}

export function createSentryReporter({ dsn, environment = 'production' }, { fetchImpl = fetch } = {}) {
    const parsed = parseDsn(dsn);
    if (!parsed) return null;
    // At most 30 events a minute, so an outage cannot turn into a flood.
    let windowStart = 0, sent = 0;
    return {
        name: 'sentry',
        async capture(error, context) {
            const now = Date.now();
            if (now - windowStart > 60_000) { windowStart = now; sent = 0; }
            if (sent >= 30) return;
            sent += 1;
            const event = buildEvent(error, context, environment);
            const body = [{ event_id: event.event_id, sent_at: event.timestamp }, { type: 'event' }, event].map(part => JSON.stringify(part)).join('\n');
            try {
                const response = await fetchImpl(parsed.endpoint, {
                    method: 'POST', body, signal: AbortSignal.timeout(5000),
                    headers: { 'Content-Type': 'application/x-sentry-envelope', 'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.key}, sentry_client=manly-api/1` }
                });
                if (!response.ok) log('warn', 'errors.report_rejected', { status: response.status });
            } catch (reportError) {
                log('warn', 'errors.report_failed', { kind: errorKind(reportError) });
            }
        }
    };
}
