import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { Product } from '../src/models/product.models.js';
import { User } from '../src/models/user.model.js';
import { provisionOwner } from '../scripts/provision-owner.js';

test('dashboard protects inventory and reports actual catalog activity', async () => {
    const mongo = await MongoMemoryServer.create();
    const previousOrigin = process.env.STOREFRONT_ORIGINS;
    let server;
    try {
        await mongoose.connect(mongo.getUri(), { dbName: 'owner_dashboard_test' });
        const password = 'Dashboard-fixture-2026';
        const owner = await User.create({ username: 'dash-owner', fullname: 'Dashboard Owner', email: 'dash-owner@example.test', password });
        await User.create({ username: 'dash-rider', fullname: 'Dashboard Rider', email: 'dash-rider@example.test', password });
        await provisionOwner(String(owner._id));

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;
        const dashboard = cookie => fetch(origin + '/api/owner/dashboard', { headers: cookie ? { Cookie: cookie } : {} });
        async function login(loginField) {
            const response = await fetch(origin + '/api/users/login', {
                method: 'POST',
                headers: { Origin: origin, 'X-Requested-With': 'manly-storefront', 'Content-Type': 'application/json' },
                body: JSON.stringify({ loginField, password }),
            });
            assert.equal(response.status, 200);
            await response.json();
            return response.headers.getSetCookie()[0].split(';')[0];
        }
        assert.equal((await dashboard()).status, 401);
        assert.equal((await dashboard(await login('dash-rider'))).status, 403);
        const cookie = await login('dash-owner');
        const empty = (await (await dashboard(cookie)).json()).data;
        assert.deepEqual(empty.inventory, { published: 0, shelfUnits: 0, lowStock: 0, outOfStock: 0, madeToOrder: 0 });
        assert.equal(empty.activity.length, 7);
        assert.ok(empty.activity.every(day => day.productsAdded === 0));
        assert.deepEqual(empty.recentProducts, []);

        const category = new mongoose.Types.ObjectId();
        const now = new Date();
        const utcDay = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(now);
        const fixture = (slug, availability, stock, publicationState = 'published', createdAt = now) => ({
            name: slug, slug, category, stock, publicationState, createdAt,
            publicCatalog: { name: slug, availability },
            catalogueImage: { bytes: Buffer.from('private-photo') },
        });
        await Product.collection.insertMany([
            fixture('stocked-panel', 'in_stock', 3),
            fixture('empty-panel', 'out_of_stock', 0),
            fixture('custom-panel', 'made_to_order', 0),
            fixture('draft-panel', 'in_stock', 10, 'draft'),
            fixture('older-panel', 'in_stock', 7, 'published', new Date(now.getTime() - 8 * 86400000)),
        ]);
        const response = await dashboard(cookie);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const { data } = await response.json();
        assert.deepEqual(data.inventory, { published: 4, shelfUnits: 10, lowStock: 1, outOfStock: 1, madeToOrder: 1 });
        // The server reads the clock after the fixtures; across IST midnight its day is the next one.
        const dayAfter = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date());
        if (dayAfter === utcDay) assert.deepEqual(data.activity.at(-1), { date: utcDay, productsAdded: 4 });
        else assert.equal(data.activity.find(day => day.date === utcDay)?.productsAdded, 4);
        assert.equal(data.activity.reduce((sum, day) => sum + day.productsAdded, 0), 4, 'the 8-day-old product is outside the window');
        // No orders exist yet; the two published shelf products at or below 5 units are low stock.
        assert.deepEqual(data.sales, {
            status: 'ready', totalRevenuePaise: 0, paidOrdersCount: 0, pendingPaymentCount: 0,
            awaitingFulfillmentCount: 0, lowStockCount: 2
        });
        assert.equal(data.salesSeries.length, 30);
        assert.ok(data.salesSeries.every(day => day.revenuePaise === 0 && day.ordersCount === 0));
        assert.deepEqual(data.recentOrders, []);
        assert.deepEqual(data.lowStockProducts.map(product => [product.slug, product.stock]), [['empty-panel', 0], ['stocked-panel', 3]]);
        assert.equal(data.recentProducts.length, 5);
        assert.deepEqual(data.recentProducts.at(-1), {
            name: 'older-panel', slug: 'older-panel', publicationState: 'published', availability: 'in_stock', stock: 7,
        });
        assert.equal(JSON.stringify(data).includes('catalogueImage'), false);
    } finally {
        if (previousOrigin === undefined) delete process.env.STOREFRONT_ORIGINS;
        else process.env.STOREFRONT_ORIGINS = previousOrigin;
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
    }
});
