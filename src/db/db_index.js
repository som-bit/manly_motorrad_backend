import mongoose from 'mongoose';
import { performance } from 'node:perf_hooks';
import { DB_NAME } from '../constants.js';
import { debugEnabled, errorKind, log } from '../utils/logger.js';

export async function connectMongo(uri, dbName, mode) {
    const started = performance.now();
    if (debugEnabled()) {
        // Mongoose passes query/update arguments too. Keep only collection and method.
        mongoose.set('debug', (collection, operation) => {
            log('debug', 'db.operation', { collection, operation });
        });
    }
    log('debug', 'db.connecting', { mode });
    try {
        await mongoose.connect(uri, { dbName });
    } catch (error) {
        log('error', 'db.connect_failed', {
            mode, kind: errorKind(error), durationMs: Math.round(performance.now() - started),
        });
        throw new Error('Could not connect to MongoDB');
    }
    log('info', 'db.connected', { mode, durationMs: Math.round(performance.now() - started) });
    mongoose.connection.on('error', error => log('error', 'db.connection_error', { mode, kind: errorKind(error) }));
    mongoose.connection.on('disconnected', () => log('warn', 'db.disconnected', { mode }));
    mongoose.connection.on('reconnected', () => log('info', 'db.reconnected', { mode }));
}

export default async function connectDB() {
    const { MONGODB_URL, MONGODB_DB_NAME, NODE_ENV } = process.env;
    if (!MONGODB_URL) throw new Error('MONGODB_URL is required');
    if (NODE_ENV === 'production' && !MONGODB_DB_NAME?.trim()) {
        throw new Error('MONGODB_DB_NAME is required in production');
    }
    await connectMongo(MONGODB_URL, MONGODB_DB_NAME?.trim() || DB_NAME, 'configured');
}
