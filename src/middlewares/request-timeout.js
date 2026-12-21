import { log } from '../utils/logger.js';
import { errorBody } from '../utils/api_error.js';

// Answers 503 when a request has not started its response within ms, so a
// stuck handler cannot hold a client (or the proxy in front) open until the
// platform cuts the connection with a bare 502. The handler is not cancelled,
// so the 503 is a promise only that the client stops waiting; a response that
// has begun streaming, such as a CSV export, is left alone. Uploads are exempt:
// a phone on a slow link can take longer than ms just to send its photos, and a
// 503 mid-upload would invite a retry of work the server then completes. The
// server's requestTimeout bounds how long a body may take to arrive.
export function requestTimeout(ms) {
    return (req, res, next) => {
        if (req.is('multipart/form-data')) return next();
        const timer = setTimeout(() => {
            if (res.headersSent) return;
            log('warn', 'http.request_timeout', { method: req.method, timeoutMs: ms });
            res.set('Cache-Control', 'no-store').status(503).json(errorBody('The request took too long. Try again.'));
        }, ms);
        timer.unref();
        res.once('close', () => clearTimeout(timer));
        next();
    };
}
