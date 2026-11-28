import mongoose from 'mongoose';
import { DB_NAME } from '../constants.js';

export default async function connectDB() {
    const { MONGODB_URL, MONGODB_DB_NAME, NODE_ENV } = process.env;
    if (!MONGODB_URL) throw new Error('MONGODB_URL is required');
    if (NODE_ENV === 'production' && !MONGODB_DB_NAME?.trim()) {
        throw new Error('MONGODB_DB_NAME is required in production');
    }
    try {
        await mongoose.connect(MONGODB_URL, { dbName: MONGODB_DB_NAME?.trim() || DB_NAME });
        console.log('MongoDB connected');
    } catch {
        throw new Error('Could not connect to MongoDB');
    }
}
