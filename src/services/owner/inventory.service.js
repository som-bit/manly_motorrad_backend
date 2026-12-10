import { Order, activeOrderFilter } from '../../models/orders.model.js';
import { Product } from '../../models/product.models.js';
import { StockMovement } from '../../models/stock-movement.model.js';
import { StoreSettings } from '../../models/store-settings.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { log } from '../../utils/logger.js';
import { shelfStockUpdate, stockProduct, stockProductFields } from '../checkout/shelf-inventory.js';
import { recordAudit } from './audit.service.js';

export const defaultLowStockThreshold = 5;

export async function storeLowStockThreshold() {
    const settings = await StoreSettings.findById('store').select('lowStockThreshold').lean();
    return Number.isSafeInteger(settings?.lowStockThreshold) ? settings.lowStockThreshold : defaultLowStockThreshold;
}

// The product's own threshold, else the store default.
export const thresholdExpression = fallback => ({ $ifNull: ['$lowStockThreshold', fallback] });

export function lowStockFilter(fallback) {
    return {
        publicationState: 'published',
        'publicCatalog.availability': { $in: ['in_stock', 'out_of_stock'] },
        stock: { $gte: 0 },
        $expr: { $lte: ['$stock', thresholdExpression(fallback)] }
    };
}

// Units held by unpaid checkouts, per product id. Shelf stock is already net
// of these: on hand = stock + reserved.
export async function reservedUnits(productIds) {
    if (!productIds.length) return new Map();
    const rows = await Order.aggregate([
        { $match: { ...activeOrderFilter, 'items.product': { $in: productIds } } },
        { $unwind: '$items' },
        { $match: { 'items.product': { $in: productIds } } },
        { $group: { _id: '$items.product', units: { $sum: '$items.quantity' } } }
    ]);
    return new Map(rows.map(row => [String(row._id), row.units]));
}

// Records stock movements, inside the caller's transaction when given one.
export async function recordStockMovements(movements, session = null) {
    if (!movements.length) return;
    await StockMovement.insertMany(movements, { session });
}

export async function setShelfStock(actor, productId, { stock, expectedStock, resumeSales }) {
    const product = await Product.findOneAndUpdate({ _id: productId, stock: expectedStock },
        shelfStockUpdate(stock, resumeSales), { returnDocument: 'after', updatePipeline: true }).select(stockProductFields).lean();
    if (!product) {
        if (!await Product.exists({ _id: productId })) throw new ApiError(404, 'Product not found');
        const message = 'Product stock changed';
        log('debug', 'owner.stock_conflict', { code: 'stock_changed' });
        throw new ApiError(409, message, [{ field: 'expectedStock', message, code: 'stock_changed' }]);
    }
    if (stock !== expectedStock) {
        await recordStockMovements([{
            product: product._id, delta: stock - expectedStock, stockAfter: stock, reason: 'owner_set', actor: actor._id
        }]);
    }
    log('debug', 'owner.stock_updated', { availability: product.publicCatalog?.availability ?? null });
    await recordAudit(actor, 'product.stock_set', { type: 'product', id: productId }, { stock, delta: stock - expectedStock });
    return stockProduct(product);
}

export async function stockHistory(productId, { cursor, limit }) {
    if (!await Product.exists({ _id: productId })) throw new ApiError(404, 'Product not found');
    const filter = { product: productId };
    if (cursor) filter.$or = cursorFilter(cursor);
    const rows = await StockMovement.find(filter).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return {
        movements: page.map(entry => ({
            id: String(entry._id), delta: entry.delta, stockAfter: entry.stockAfter ?? null, reason: entry.reason,
            reference: entry.refType ? { type: entry.refType, id: entry.refId } : null,
            byOwner: Boolean(entry.actor), createdAt: entry.createdAt.toISOString()
        })),
        nextCursor
    };
}
