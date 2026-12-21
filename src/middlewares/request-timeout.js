import { log } from '../utils/logger.js';

// Answers 503 when a request has not started its response within ms, so a
// stuck handler cannot hold a client (or the proxy in front) open until the
// platform cuts the connection with a bare 502. The handler is not cancelled;
// a response that has begun streaming, such as a CSV export, is left alone.
export function requestTimeout(ms) {
    return (req, res, next) => {
        const timer = setTimeout(() => {
            if (res.headersSent) return;
            log('warn', 'http.request_timeout', { method: req.method, timeoutMs: ms });
            res.set('Cache-Control', 'no-store').status(503).json({ success: false, message: 'The request took too long. Try again.', errors: [] });
        }, ms);
        timer.unref();
        res.once('close', () => clearTimeout(timer));
        next();
    };
}
