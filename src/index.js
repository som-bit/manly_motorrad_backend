import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB from './db/db_index.js';
import { errorKind, log } from './utils/logger.js';

dotenv.config();
dotenv.config({ path: './env' });

// Node exits on an unhandled rejection; name it first. Never log the reason itself.
process.on('unhandledRejection', reason => {
    log('error', 'api.unhandled_rejection', { kind: errorKind(reason) });
    process.exitCode = 1;
    throw reason;
});

let startupStage = 'port';
try {
    const port = Number(process.env.PORT || 8000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port');
    startupStage = 'configuration';
    if (process.env.NODE_ENV === 'production') {
        const origins = (process.env.STOREFRONT_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean);
        if (origins.length === 0 || origins.some(origin => {
            try {
                const url = new URL(origin);
                return url.protocol !== 'https:' || url.origin !== origin;
            } catch {
                return true;
            }
        })) throw new Error('STOREFRONT_ORIGINS must contain exact HTTPS origins in production');
    }
    startupStage = 'database';
    await connectDB();
    startupStage = 'application';
    const { app } = await import('./app.js');
    const { Review } = await import('./models/reviews.models.js');
    await Review.init();
    const { RecoveryJob } = await import('./models/recovery-job.model.js');
    const { startRecoveryWorker } = await import('./utils/recovery-delivery.js');
    const { startCheckoutExpiration } = await import('./utils/checkout-expiration.js');
    let stopWorker;
    if (app.locals.recoveryMailer?.processNext) {
        await RecoveryJob.init();
        stopWorker = startRecoveryWorker(app.locals.recoveryMailer);
    }
    const server = app.listen(port, () => log('info', 'api.listening', { port, mode: 'configured' }));
    const stopCheckoutExpiration = startCheckoutExpiration();
    async function stop() {
        await Promise.all([new Promise(resolve => server.close(resolve)), stopCheckoutExpiration()]);
        await stopWorker?.();
        await mongoose.disconnect();
    }
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    server.once('error', error => {
        log('error', 'api.listener_failed', { port, kind: errorKind(error) });
        process.exit(1);
    });
} catch (error) {
    log('error', 'api.startup_failed', { stage: startupStage, kind: errorKind(error) });
    await mongoose.disconnect();
    process.exitCode = 1;
}
