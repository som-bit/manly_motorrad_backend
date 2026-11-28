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
    const server = app.listen(port, () => console.log(`API listening on port ${port}`));
    server.once('error', error => {
        console.error('API listener failed:', error.code ?? error.name);
        process.exit(1);
    });
} catch (error) {
    console.error('API startup failed:', error.message);
    await mongoose.disconnect();
    process.exitCode = 1;
}
