import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB from './db/db_index.js';

dotenv.config();
dotenv.config({ path: './env' });

try {
    const port = Number(process.env.PORT || 8000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port');
    await connectDB();
    const { app } = await import('./app.js');
    const { RecoveryJob } = await import('./models/recovery-job.model.js');
    const { startRecoveryWorker } = await import('./utils/recovery-delivery.js');
    let stopWorker;
    if (app.locals.recoveryMailer?.processNext) {
        await RecoveryJob.init();
        stopWorker = startRecoveryWorker(app.locals.recoveryMailer);
    }
    const server = app.listen(port, () => console.log(`API listening on port ${port}`));
    async function stop() {
        await new Promise(resolve => server.close(resolve));
        await stopWorker?.();
        await mongoose.disconnect();
    }
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    server.once('error', error => {
        console.error('API listener failed:', error.code ?? error.name);
        process.exit(1);
    });
} catch (error) {
    console.error('API startup failed:', error.message);
    await mongoose.disconnect();
    process.exitCode = 1;
}
