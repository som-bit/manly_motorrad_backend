import { errorReporter } from '../../container.js';

// Sends an unhandled error or a 5xx to the error tracker, when one is configured
// (SENTRY_DSN). Never throws and never delays the response: the caller does not wait.
// context: { requestId, method, route, status }
export function reportError(error, context) {
    try {
        const reporter = errorReporter();
        if (reporter) void reporter.capture(error, context);
    } catch {
        // Reporting must never turn one failure into two.
    }
}
