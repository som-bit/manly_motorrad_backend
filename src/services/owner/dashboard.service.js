import { CustomOrder } from '../../models/custom-order.model.js';
import { Product } from '../../models/product.models.js';
import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { log } from '../../utils/logger.js';
import { recentOrderFields, summarizeRecentOrder } from '../../utils/order-projections.js';
import { stockProduct, stockProductFields } from '../checkout/shelf-inventory.js';
import { lowStockFilter, storeLowStockThreshold, thresholdExpression } from './inventory.service.js';

const timeZone = 'Asia/Kolkata';
const dateFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});
const dayMs = 86400000;
const stockOnHand = {
    $cond: [
        { $isNumber: '$stock' },
        { $max: [0, { $trunc: '$stock' }] },
        0,
    ],
};
const countedStock = { $in: ['$publicCatalog.availability', ['in_stock', 'out_of_stock']] };
const emptyInventory = { published: 0, shelfUnits: 0, lowStock: 0, outOfStock: 0, madeToOrder: 0 };
const maximum = Number.MAX_SAFE_INTEGER;
const paid = { ...checkoutOrderFilter, status: 'paid' };
const validPaise = {
    $cond: [{ $isNumber: '$totalPaise' }, { $and: [
        { $gte: ['$totalPaise', 0] }, { $lte: ['$totalPaise', maximum] },
        { $eq: ['$totalPaise', { $trunc: '$totalPaise' }] }
    ] }, false]
};

function dateKey(value) {
    const parts = Object.fromEntries(dateFormat.formatToParts(value).map(({ type, value }) => [type, value]));
    return [parts.year, parts.month, parts.day].join('-');
}

function safeCount(value) {
    const count = Number(value ?? 0);
    return Number.isNaN(count) ? 0 : Math.min(maximum, Math.max(0, Math.trunc(count)));
}

function daysFrom(first, length, makeRow) {
    return Array.from({ length }, (_, index) => makeRow(dateKey(first.getTime() + index * dayMs)));
}

function countWhen(condition) {
    return { $sum: { $cond: [condition, 1, 0] } };
}

// Inventory, activity, sales and attention lists for the owner dashboard.
export async function ownerDashboard() {
    const now = new Date();
    const today = new Date(`${dateKey(now)}T00:00:00+05:30`);
    const firstDay = new Date(today.getTime() - 6 * dayMs);
    const firstSaleDay = new Date(today.getTime() - 29 * dayMs);
    const nextDay = new Date(today.getTime() + dayMs);
    const threshold = await storeLowStockThreshold();
    const lowStock = lowStockFilter(threshold);

    const [
        [inventory = emptyInventory], activity, recent, [salesTotals], dailySales,
        pendingPaymentCount, awaitingFulfillmentCount, recentOrderDocs, lowStockCount, lowStockDocs,
        reconciliationOrders, reconciliationCustomOrders
    ] = await Promise.all([
        Product.aggregate([
            { $match: { publicationState: 'published' } },
            { $set: { shelfStock: stockOnHand } },
            { $group: {
                _id: null,
                published: { $sum: 1 },
                shelfUnits: { $sum: '$shelfStock' },
                lowStock: countWhen({ $and: [countedStock, { $gt: ['$shelfStock', 0] }, { $lte: ['$shelfStock', thresholdExpression(threshold)] }] }),
                outOfStock: countWhen({ $and: [countedStock, { $eq: ['$shelfStock', 0] }] }),
                madeToOrder: countWhen({ $eq: ['$publicCatalog.availability', 'made_to_order'] }),
            } },
            { $project: { _id: 0 } },
        ]),
        Product.aggregate([
            { $match: { createdAt: { $gte: firstDay, $lte: now } } },
            { $group: {
                _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: timeZone } },
                productsAdded: { $sum: 1 },
            } },
        ]),
        Product.find()
            .select('name slug publicationState publicCatalog.availability stock')
            .sort({ createdAt: -1, _id: -1 }).limit(5).lean(),
        Order.aggregate([
            { $match: paid },
            { $group: {
                _id: null, paidOrdersCount: { $sum: 1 },
                totalRevenuePaise: { $sum: { $cond: [{ $and: [
                    { $eq: ['$currency', 'INR'] }, validPaise
                ] }, '$totalPaise', 0] } }
            } }
        ]),
        Order.aggregate([
            { $match: { ...paid, currency: 'INR', $expr: validPaise,
                paidAt: { $type: 'date', $gte: firstSaleDay, $lt: nextDay } } },
            { $group: {
                _id: { $dateToString: { date: '$paidAt', format: '%Y-%m-%d', timezone: timeZone } },
                revenuePaise: { $sum: '$totalPaise' }, ordersCount: { $sum: 1 }
            } }
        ]),
        Order.countDocuments({ ...checkoutOrderFilter, status: { $in: ['pending_payment', 'payment_processing'] } }),
        Order.countDocuments({ ...paid, 'fulfillment.status': { $in: ['unfulfilled', 'packed', null] } }),
        Order.find(checkoutOrderFilter).select(recentOrderFields).sort({ createdAt: -1, _id: -1 }).limit(8).lean(),
        Product.countDocuments(lowStock),
        Product.find(lowStock).select(stockProductFields).sort({ stock: 1, _id: 1 }).limit(10).lean(),
        Order.countDocuments({ ...checkoutOrderFilter, reconciliationRequiredAt: { $type: 'date' } }),
        CustomOrder.countDocuments({ reconciliationRequiredAt: { $type: 'date' } })
    ]);

    const counts = new Map(activity.map(row => [row._id, row.productsAdded]));
    const days = daysFrom(firstDay, 7, date => ({ date, productsAdded: safeCount(counts.get(date)) }));
    const salesByDay = new Map(dailySales.map(row => [row._id, row]));
    const salesSeries = daysFrom(firstSaleDay, 30, date => {
        const row = salesByDay.get(date);
        return { date, revenuePaise: safeCount(row?.revenuePaise), ordersCount: safeCount(row?.ordersCount) };
    });
    const recentProducts = recent.map(product => ({
        name: product.name,
        slug: product.slug ?? null,
        publicationState: product.publicationState ?? 'draft',
        availability: product.publicCatalog?.availability ?? null,
        stock: Number.isFinite(product.stock) ? safeCount(product.stock) : 0,
    }));

    log('debug', 'owner.dashboard_retrieved', { recentOrdersCount: recentOrderDocs.length, lowStockProductsCount: lowStockDocs.length });
    return {
        inventory: Object.fromEntries(Object.entries(inventory).map(([key, value]) => [key, safeCount(value)])),
        activity: days,
        recentProducts,
        sales: {
            status: 'ready', totalRevenuePaise: safeCount(salesTotals?.totalRevenuePaise),
            paidOrdersCount: safeCount(salesTotals?.paidOrdersCount), pendingPaymentCount: safeCount(pendingPaymentCount),
            awaitingFulfillmentCount: safeCount(awaitingFulfillmentCount), lowStockCount: safeCount(lowStockCount)
        },
        salesSeries,
        needsAttention: { reconciliationRequired: safeCount(reconciliationOrders) + safeCount(reconciliationCustomOrders) },
        recentOrders: recentOrderDocs.map(summarizeRecentOrder),
        lowStockProducts: lowStockDocs.map(stockProduct)
    };
}
