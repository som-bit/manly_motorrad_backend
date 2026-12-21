import mongoose from 'mongoose';

// Reports whether the API can reach its database. The answer is cached for a
// few seconds so a public endpoint cannot be used to hammer MongoDB, and it
// carries no error text, host names or connection strings.
const cacheMs = 5000;
const pingTimeoutMs = 2000;
let cached = null;

async function databaseUp() {
    if (mongoose.connection.readyState !== 1) return false;
    try {
        await mongoose.connection.db.command({ ping: 1 }, { timeoutMS: pingTimeoutMs });
        return true;
    } catch {
        return false;
    }
}

export async function healthStatus(now = Date.now()) {
    if (!cached || now - cached.at >= cacheMs) cached = { at: now, up: await databaseUp() };
    return { status: cached.up ? 'ok' : 'degraded', database: cached.up ? 'up' : 'down', uptimeSeconds: Math.round(process.uptime()) };
}

// Tests only: forget the cached answer.
export const resetHealthCache = () => { cached = null; };
