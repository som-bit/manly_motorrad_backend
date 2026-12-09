import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { app } from '../src/app.js';
import { Product } from '../src/models/product.models.js';
import { seedCatalogFixtures } from '../tests/helpers/catalog-fixtures.js';

// Deliberately ignores production MongoDB configuration. All data is disposable.
const mongo = await MongoMemoryServer.create();
await mongoose.connect(mongo.getUri(), { dbName: 'catalog_m1_demo' });
await Product.init();
await seedCatalogFixtures();
const port = Number(process.env.PORT || 8000);
const server = app.listen(port, '127.0.0.1', () => {
    console.log(`Synthetic catalogue demo: http://127.0.0.1:${port}/api/catalog/products`);
    console.log(`Detail: http://127.0.0.1:${port}/api/catalog/products/carbon-cafe-racer-side-panels`);
});
async function stop() {
    await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
