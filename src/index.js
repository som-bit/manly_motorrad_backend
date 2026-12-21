import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB from './db/db_index.js';
import { startupConfig } from './config.js';
import { errorKind, log } from './utils/logger.js';
import { reportError } from './services/observability/error-reporting.service.js';
import { configureServerTimeouts, gracefulShutdown, handleShutdownSignals } from './utils/server-lifecycle.js';

dotenv.config();
dotenv.config({ path: './env' });

// An unhandled rejection is rethrown so it lands in the handler below and the
// process exits; name it first and never log the reason itself.
process.on('unhandledRejection', reason => {
    log('error', 'api.unhandled_rejection', { kind: errorKind(reason) });
    process.exitCode = 1;
    throw reason;
});

// Report the crash (when SENTRY_DSN is set), give the report a moment to leave, then exit.
process.on('uncaughtException', error => {
    log('error', 'api.uncaught_exception', { kind: errorKind(error) });
    reportError(error, {});
    setTimeout(() => process.exit(1), 1000);
});

let startupStage = 'configuration';
try {
    const { port } = startupConfig();
    startupStage = 'database';
    await connectDB();
    startupStage = 'application';
    const { app } = await import('./app.js');
    const { Review } = await import('./models/reviews.models.js');
    await Review.init();
    const { RecoveryJob } = await import('./models/recovery-job.model.js');
    const { startRecoveryWorker } = await import('./services/notifications/recovery-worker.js');
    const { Notification } = await import('./models/notification.model.js');
    const { startNotificationWorker } = await import('./services/notifications/notification-worker.js');
    const { startCheckoutExpiration } = await import('./services/checkout/checkout-expiration.js');
    let stopWorker;
    if (app.locals.recoveryMailer?.processNext) {
        await RecoveryJob.init();
        stopWorker = startRecoveryWorker(app.locals.recoveryMailer);
    }
    await Notification.init();
    const stopNotifications = startNotificationWorker();
    const server = app.listen(port, () => log('info', 'api.listening', { port, mode: 'configured' }));
    const stopCheckoutExpiration = startCheckoutExpiration();
    configureServerTimeouts(server);
    handleShutdownSignals(() => gracefulShutdown({
        server, stops: [stopCheckoutExpiration, () => stopWorker?.(), stopNotifications, () => mongoose.disconnect()]
    }));
    server.once('error', error => {
        log('error', 'api.listener_failed', { port, kind: errorKind(error) });
        process.exit(1);
    });
} catch (error) {
    log('error', 'api.startup_failed', { stage: startupStage, kind: errorKind(error) });
    await mongoose.disconnect();
    process.exitCode = 1;
}
