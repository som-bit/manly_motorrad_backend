import { log } from './logger.js';

// Node's default keep-alive (5 s) is shorter than the idle time most proxies
// keep a connection for. Closing a connection the proxy is about to reuse
// shows up as sporadic 502s, so the server outlasts the proxy. A request must
// arrive in full within requestTimeout.
export function configureServerTimeouts(server) {
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    server.requestTimeout = 120_000;
}

// Stops accepting connections, lets in-flight requests finish, then runs each
// stop in order (workers before the database). After timeoutMs it gives up and
// exits 1 so the platform never has to kill it.
export async function gracefulShutdown({ server, stops = [], timeoutMs = 25_000, exit = code => process.exit(code) }) {
    const timer = setTimeout(() => {
        log('error', 'api.shutdown_timed_out', { timeoutMs });
        exit(1);
    }, timeoutMs);
    timer.unref();
    log('info', 'api.shutting_down');
    try {
        const closed = new Promise(resolve => server.close(resolve));
        // Keep-alive connections that go idle while draining would hold close() open.
        const sweep = setInterval(() => server.closeIdleConnections?.(), 250);
        server.closeIdleConnections?.();
        await closed;
        clearInterval(sweep);
        for (const stop of stops) await stop();
        clearTimeout(timer);
        log('info', 'api.shutdown_complete');
        exit(0);
    } catch (error) {
        clearTimeout(timer);
        log('error', 'api.shutdown_failed', { kind: error?.name ?? 'Error' });
        exit(1);
    }
}

// SIGTERM (Render deploys and restarts) and SIGINT start one shutdown; repeats are ignored.
export function handleShutdownSignals(shutdown, signals = ['SIGTERM', 'SIGINT'], bus = process) {
    let started = false;
    for (const signal of signals) {
        bus.on(signal, () => {
            if (started) return;
            started = true;
            shutdown();
        });
    }
}
