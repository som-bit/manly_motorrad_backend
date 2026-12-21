import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { Refund } from '../../models/refund.model.js';
import { istTimestamp, reportTimeZone } from '../../utils/ist-range.js';

// Revenue is the total of paid checkout orders (tax and shipping included, after
// any coupon), counted on the day payment was received. Refunds are reported
// beside it, by the day they were processed, never netted into an order. Custom
// orders are not part of these reports.
const paidIn = ({ from, to }) => ({ ...checkoutOrderFilter, status: 'paid', paidAt: { $gte: from, $lt: to } });
const paise = field => ({ $cond: [{ $isNumber: field }, { $trunc: field }, 0] });
const day = { $dateToString: { format: '%Y-%m-%d', date: '$paidAt', timezone: reportTimeZone } };

const zero = { orders: 0, revenuePaise: 0, couponDiscountPaise: 0, couponOrders: 0 };

export async function salesSummary(range) {
    const [[totals = zero], daily, [refunds]] = await Promise.all([
        Order.aggregate([
            { $match: paidIn(range) },
            { $group: {
                _id: null, orders: { $sum: 1 }, revenuePaise: { $sum: paise('$totalPaise') },
                couponDiscountPaise: { $sum: paise('$discountPaise') },
                couponOrders: { $sum: { $cond: [{ $gt: [paise('$discountPaise'), 0] }, 1, 0] } }
            } }
        ]),
        Order.aggregate([
            { $match: paidIn(range) },
            { $group: { _id: day, orders: { $sum: 1 }, revenuePaise: { $sum: paise('$totalPaise') } } },
            { $sort: { _id: 1 } }
        ]),
        Refund.aggregate([
            { $match: { sourceType: 'order', status: 'processed', processedAt: { $gte: range.from, $lt: range.to } } },
            { $group: { _id: null, refunds: { $sum: 1 }, refundedPaise: { $sum: '$amountPaise' } } }
        ])
    ]);
    const refundedPaise = refunds?.refundedPaise ?? 0;
    return {
        range: { from: range.fromDate, to: range.toDate, timeZone: reportTimeZone }, currency: 'INR',
        orders: totals.orders, revenuePaise: totals.revenuePaise,
        averageOrderValuePaise: totals.orders ? Math.round(totals.revenuePaise / totals.orders) : 0,
        couponDiscountPaise: totals.couponDiscountPaise, couponOrders: totals.couponOrders,
        refunds: refunds?.refunds ?? 0, refundedPaise, netRevenuePaise: totals.revenuePaise - refundedPaise,
        daily: daily.map(row => ({ date: row._id, orders: row.orders, revenuePaise: row.revenuePaise }))
    };
}

// Units and line revenue (unit price x quantity, before coupons and shipping) per product.
export async function topProducts(range, limit) {
    const rows = await Order.aggregate([
        { $match: paidIn(range) },
        { $unwind: '$items' },
        { $group: {
            _id: '$items.product', slug: { $last: '$items.slug' }, name: { $last: '$items.name' },
            units: { $sum: paise('$items.quantity') },
            revenuePaise: { $sum: { $multiply: [paise('$items.quantity'), paise('$items.unitPricePaise')] } }
        } },
        { $sort: { revenuePaise: -1, units: -1, _id: 1 } },
        { $limit: limit }
    ]);
    return {
        range: { from: range.fromDate, to: range.toDate, timeZone: reportTimeZone }, currency: 'INR',
        products: rows.map(row => ({
            productId: String(row._id), slug: row.slug ?? null, name: row.name ?? null, units: row.units, revenuePaise: row.revenuePaise
        }))
    };
}

export const orderCsvHeader = ['order_id', 'created_at_ist', 'paid_at_ist', 'payment_status', 'fulfillment_status', 'items', 'units',
    'subtotal_inr', 'shipping_inr', 'discount_inr', 'coupon_code', 'total_inr', 'refunded_inr'];

const rupees = value => Number.isSafeInteger(value) ? (value / 100).toFixed(2) : '';

// A cell that starts with = + - @ (or a tab or return) would run as a formula in a spreadsheet.
export function csvCell(value) {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const csvLine = cells => cells.map(csvCell).join(',') + '\r\n';

// Every checkout order created in the range, newest first, as CSV chunks.
// Customer names, phones and addresses are deliberately not exported.
export async function* orderCsv(range) {
    yield csvLine(orderCsvHeader);
    const filter = { ...checkoutOrderFilter, createdAt: { $gte: range.from, $lt: range.to } };
    const select = 'createdAt paidAt status fulfillment.status items.quantity subtotalPaise shippingPaise discountPaise coupon.code totalPaise refundedPaise';
    for await (const order of Order.find(filter).sort({ createdAt: -1, _id: -1 }).select(select).lean().cursor()) {
        yield csvLine([
            order._id, istTimestamp(order.createdAt), istTimestamp(order.paidAt), order.status, order.fulfillment?.status ?? '',
            order.items?.length ?? 0, (order.items ?? []).reduce((sum, item) => sum + (item.quantity ?? 0), 0),
            rupees(order.subtotalPaise), rupees(order.shippingPaise), rupees(order.discountPaise ?? 0), order.coupon?.code ?? '',
            rupees(order.totalPaise), rupees(order.refundedPaise ?? 0)
        ]);
    }
}
