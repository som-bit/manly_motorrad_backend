import mongoose from 'mongoose';
import { evaluateCheckout } from './checkout-quote.service.js';
import { Order, activeOrderFilter, checkoutOrderFilter } from '../../models/orders.model.js';
import { Product } from '../../models/product.models.js';
import { PaymentEvent } from '../../models/payment-event.model.js';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { log } from '../../utils/logger.js';
import { mongoErrorFields } from '../../utils/mongo-errors.js';
import { paymentUnavailable, supportedPaymentAmount } from '../payments/razorpay-checkout.js';
import { shelfStockUpdate } from './shelf-inventory.js';
import { StockMovement } from '../../models/stock-movement.model.js';
import { recordStockMovements } from '../owner/inventory.service.js';
import { Notification } from '../../models/notification.model.js';
import { Coupon } from '../../models/coupon.model.js';
import { claimCouponUse, couponAdjuster, releaseCouponUse } from '../owner/coupon.service.js';
import { orderLifecycle } from './order.state.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';

const conflictMessages = {
    quote_changed: 'The checkout quote changed',
    empty_cart: 'The cart is empty',
    cart_unavailable: 'One or more cart items cannot be quoted',
    shipping_not_configured: 'Shipping is not configured',
    pricing_not_configured: 'Pricing is not configured',
    destination_not_serviceable: 'This destination is not serviceable',
    insufficient_stock: 'There is not enough stock to reserve this cart',
    payment_amount_unsupported: 'This total is outside the sandbox payment range',
    active_order_conflict: 'An unpaid order already exists',
    order_not_cancelable: 'This order cannot be canceled'
};

export function checkoutConflict(code, orderId) {
    const message = conflictMessages[code];
    const field = code === 'order_not_cancelable' ? 'order' : 'checkout';
    log('debug', 'checkout.payment_conflict', { code });
    return new ApiError(409, message, [{ field, message, code, ...(orderId && { orderId: String(orderId) }) }]);
}

let indexedDatabase;
let indexSetup;
let lastIndexFailure;
export async function ensureCheckoutIndexes() {
    const database = mongoose.connection.db;
    if (!database) throw Object.assign(paymentUnavailable(), { reason: 'database_not_connected' });
    if (indexedDatabase !== database || !indexSetup) {
        indexedDatabase = database;
        const setup = Promise.all([
            Order.createIndexes(), PaymentEvent.createCollection(), StockMovement.createCollection(), Coupon.createCollection(),
            Notification.createCollection()
        ]);
        indexSetup = setup;
        try {
            await setup;
            lastIndexFailure = undefined;
        } catch (error) {
            if (indexSetup === setup) indexSetup = undefined;
            const fields = mongoErrorFields(error);
            const failure = JSON.stringify(fields);
            if (failure !== lastIndexFailure) log('warn', 'payment.index_setup_failed', fields);
            lastIndexFailure = failure;
            throw Object.assign(paymentUnavailable(), { reason: 'index_setup_failed', mongo: fields });
        }
        return;
    }
    try {
        await indexSetup;
    } catch {
        throw Object.assign(paymentUnavailable(), { reason: 'index_setup_failed' });
    }
}

export function checkoutTransaction(work) {
    return mongoose.connection.transaction(work, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
}

export function ownedOrder(user, _id, projection) {
    return Order.findOne({ ...checkoutOrderFilter, user, _id }, projection).lean();
}

export function orderById(_id) {
    return Order.findOne({ ...checkoutOrderFilter, _id }).lean();
}

export async function existingAttempt(user, { attemptKey, addressId, expectedTotalPaise }, session = null) {
    const order = await Order.findOne({ ...checkoutOrderFilter, user, attemptKey }).session(session).lean();
    if (order && (order.addressId !== addressId || order.totalPaise !== expectedTotalPaise)) {
        throw checkoutConflict('quote_changed', order._id);
    }
    return order;
}

export async function requireNoActiveOrder(user, session = null) {
    const active = await Order.findOne({ ...activeOrderFilter, user }).select('_id').session(session).lean();
    if (active) throw checkoutConflict('active_order_conflict', active._id);
}

export async function evaluatePaymentQuote(userId, inputs, session = null) {
    const adjust = inputs.couponCode ? couponAdjuster(inputs.couponCode, userId) : null;
    const details = await evaluateCheckout(userId, inputs.addressId, session, { buyNow: inputs.buyNow ?? null, adjust });
    const { quote, insufficientStock } = details;
    if (quote.status !== 'quoted') {
        throw checkoutConflict(insufficientStock && quote.reason === 'cart_unavailable'
            ? 'insufficient_stock' : quote.reason);
    }
    if (quote.totalPaise !== inputs.expectedTotalPaise) throw checkoutConflict('quote_changed');
    if (!supportedPaymentAmount(quote.totalPaise)) throw checkoutConflict('payment_amount_unsupported');
    return details;
}

export async function reserveCheckout(userId, inputs, durationMs, keyId) {
    await ensureCheckoutIndexes();
    const user = userId;
    try {
        const result = await checkoutTransaction(async session => {
            const existing = await existingAttempt(user, inputs, session);
            if (existing) return { order: existing, created: false };
            await requireNoActiveOrder(user, session);
            const { quote, products, items, address, cartRevision } = await evaluatePaymentQuote(userId, inputs, session);

            const _id = new mongoose.Types.ObjectId();
            const snapshots = [], movements = [];
            for (const { product, quantity } of items) {
                const stored = products.get(product.slug);
                const { name, price } = stored.publicCatalog;
                const result = await Product.updateOne({
                    _id: stored._id, slug: product.slug, stock: { $gte: quantity, $lte: Number.MAX_SAFE_INTEGER },
                    publicationState: 'published', 'publicCatalog.availability': 'in_stock',
                    'publicCatalog.name': name, 'publicCatalog.price.amount': price.amount,
                    'publicCatalog.price.currency': price.currency
                }, shelfStockUpdate({ $subtract: ['$stock', quantity] }), { session, updatePipeline: true });
                if (result.matchedCount !== 1) throw checkoutConflict('insufficient_stock');
                snapshots.push({ product: stored._id, name, slug: product.slug, quantity, unitPricePaise: product.pricePaise });
                movements.push(await stockMovement(stored._id, -quantity, 'order_reserved', _id, session));
            }
            await recordStockMovements(movements, session);
            if (quote.coupon) await claimCouponUse(quote.coupon.code, session);

            const expiresAt = new Date(Date.now() + durationMs);
            const [order] = await Order.create([{
                ...checkoutOrderFilter, _id, user, attemptKey: inputs.attemptKey, addressId: inputs.addressId,
                source: inputs.buyNow ? 'buy_now' : 'cart',
                deliveryAddress: address, cartRevision, items: snapshots,
                currency: quote.currency, subtotalPaise: quote.subtotalPaise, shippingPaise: quote.shippingPaise,
                discountPaise: quote.discountPaise,
                ...(quote.coupon && { coupon: { code: quote.coupon.code, kind: quote.coupon.kind, value: quote.coupon.value } }),
                totalPaise: quote.totalPaise, status: 'pending_payment', reservationState: 'reserved',
                expiresAt, nextSweepAt: expiresAt, creationState: 'not_started', paymentRevision: 0,
                payment: { provider: 'razorpay', keyId }
            }], { session });
            return { order: order.toObject(), created: true };
        });
        if (result.created) log('debug', 'order.stock_reserved', { itemCount: result.order.items.length });
        return result;
    } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error.code === 11000) {
            const order = await existingAttempt(user, inputs);
            if (order) return { order, created: false };
            await requireNoActiveOrder(user);
        }
        log('warn', 'payment.reservation_unavailable');
        throw paymentUnavailable();
    }
}

async function stockMovement(product, delta, reason, orderId, session) {
    const after = await Product.findById(product).select('stock').session(session).lean();
    return { product, delta, stockAfter: after?.stock ?? null, reason, refType: 'order', refId: String(orderId) };
}

export function versionFilter(order) {
    return { ...checkoutOrderFilter, _id: order._id, paymentRevision: order.paymentRevision };
}

async function clearPurchasedCart(order, session) {
    // A Buy Now purchase never touches the cart.
    if (order.source === 'buy_now') return;
    const customer = await User.findById(order.user).select('+cart +customerRevision').session(session).lean();
    const cart = customer?.cart ?? [];
    if ((customer?.customerRevision ?? null) !== order.cartRevision || cart.length !== order.items.length ||
        !cart.every(({ slug, quantity }, index) => slug === order.items[index].slug && quantity === order.items[index].quantity)) return;
    // The transaction retries if a concurrent account edit writes this user.
    await User.updateOne({ _id: order.user }, { $set: { cart: [] }, $inc: { customerRevision: 1 } }, { session });
}

export async function transitionOrder(order, status, { session, paymentId }) {
    const saved = await orderLifecycle.transition(order, status, { session, paymentId });
    if (!saved) return null;
    if (status === 'paid') {
        await clearPurchasedCart(order, session);
        await queueNotifications('order.paid', {
            sourceId: order._id, user: order.user, data: { orderRef: shortRef(order._id), linkId: String(order._id), totalPaise: order.totalPaise }
        }, session);
    }
    if (status === 'canceled') {
        const movements = [];
        for (const item of order.items) {
            // A deleted product has no shelf to restock; never credit a replacement slug.
            const result = await Product.updateOne({
                _id: item.product, stock: { $gte: 0, $lte: Number.MAX_SAFE_INTEGER - item.quantity }
            }, shelfStockUpdate({ $add: ['$stock', item.quantity] }), { session, updatePipeline: true });
            if (!result.matchedCount && await Product.exists({ _id: item.product }).session(session)) {
                throw paymentUnavailable();
            }
            if (result.matchedCount) movements.push(await stockMovement(item.product, item.quantity, 'order_released', order._id, session));
        }
        await recordStockMovements(movements, session);
        if (order.coupon?.code) await releaseCouponUse(order.coupon.code, session);
    }
    return saved;
}

export function logOrderTransition(previous, saved) {
    if (previous.status === saved.status) return;
    if (saved.status === 'paid') log('debug', 'order.stock_consumed', { itemCount: saved.items.length });
    if (saved.status === 'canceled') log('debug', 'order.stock_released', { itemCount: saved.items.length });
}
