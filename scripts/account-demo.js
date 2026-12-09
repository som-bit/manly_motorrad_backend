import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { connectMongo } from '../src/db/db_index.js';
import { log } from '../src/utils/logger.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { Session } from '../src/models/session.model.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { StoreSettings } from '../src/models/store-settings.model.js';
import { seedCatalogFixtures } from '../tests/helpers/catalog-fixtures.js';
import { provisionOwner } from './provision-owner.js';

// Never load real MongoDB credentials or provision real accounts.
process.env.NODE_ENV = 'development';
process.env.AUTH_MAIL_MODE = 'local';
process.env.STOREFRONT_ORIGINS = process.env.REVIEW_STOREFRONT_ORIGINS || 'http://localhost:3000,http://localhost:3013';
process.env.PASSWORD_RESET_URL = process.env.REVIEW_PASSWORD_RESET_URL || 'http://localhost:3013/reset-password';
const { app } = await import('../src/app.js');
const mongo = await MongoMemoryServer.create({
    instance: { args: process.platform === 'win32' ? [] : ['--nounixsocket'] }
});
await connectMongo(mongo.getUri(), 'account_local_review', 'demo');
await Promise.all([Product.init(), User.init(), Session.init(), AuthRateLimit.init(), StoreSettings.init()]);
await seedCatalogFixtures();
await User.create({ username: 'review-customer', fullname: 'Disposable Customer', email: 'review-customer@example.com', password: 'Review-customer-2026' });
const owner = await User.create({ username: 'review-owner', fullname: 'Disposable Owner', email: 'review-owner@example.com', password: 'Review-owner-2026' });
await provisionOwner(String(owner._id));
const port = Number(process.env.REVIEW_API_PORT || 8002);
const server = app.listen(port, '127.0.0.1', () => log('info', 'api.listening', { port, mode: 'demo', address: '127.0.0.1' }));
async function stop() {
    await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
