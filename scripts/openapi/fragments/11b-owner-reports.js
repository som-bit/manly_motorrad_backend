import { arrayOf, binary, object, objectId, op, queryParam } from '../helpers.js';

const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', example: '2026-04-30' };
const rangeParams = [
    queryParam('from', date, 'First day, India time (IST), inclusive. Default: 29 days before to.'),
    queryParam('to', date, 'Last day, India time (IST), inclusive. Default: today in India. At most 366 days from from.')
];
const range = object({ from: date, to: date, timeZone: { type: 'string', enum: ['Asia/Kolkata'] } });
const paise = { type: 'integer', description: 'INR, in paise' };

const owner = (summary, extra) => op({ tag: 'Owner', summary, auth: 'owner', ...extra });

export default {
    paths: {
        '/api/owner/reports/sales-summary': {
            get: owner('Sales summary', {
                description: 'Paid checkout orders counted on the India day payment was received. Revenue is order totals (shipping included, after coupons). Refunds are processed order refunds in the range, shown beside revenue and netted only in netRevenuePaise. Custom orders are not included. daily has only days with orders.',
                params: rangeParams,
                data: object({
                    range, currency: { type: 'string', enum: ['INR'] }, orders: { type: 'integer' }, revenuePaise: paise,
                    averageOrderValuePaise: paise, couponDiscountPaise: paise, couponOrders: { type: 'integer' },
                    refunds: { type: 'integer' }, refundedPaise: paise, netRevenuePaise: paise,
                    daily: arrayOf(object({ date, orders: { type: 'integer' }, revenuePaise: paise }))
                })
            })
        },
        '/api/owner/reports/top-products': {
            get: owner('Top products', {
                description: 'Products ranked by line revenue (unit price x quantity, before coupons and shipping) over paid orders in the range.',
                params: [...rangeParams, queryParam('limit', { type: 'integer', minimum: 1, maximum: 50, default: 10 })],
                data: object({
                    range, currency: { type: 'string', enum: ['INR'] },
                    products: arrayOf(object({
                        productId: objectId, slug: { type: 'string', nullable: true }, name: { type: 'string', nullable: true },
                        units: { type: 'integer' }, revenuePaise: paise
                    }))
                })
            })
        },
        '/api/owner/reports/orders.csv': {
            get: owner('Export orders as CSV', {
                description: 'Every checkout order created in the range (any status), newest first. Amounts are rupees with two decimals, times are IST. No customer names, phones or addresses. Rate limited. Cells starting with = + - @ are prefixed with a quote.',
                params: rangeParams,
                raw: {
                    ...binary(['text/csv'], 'CSV: order_id, created_at_ist, paid_at_ist, payment_status, fulfillment_status, items, units, subtotal_inr, shipping_inr, discount_inr, coupon_code, total_inr, refunded_inr'),
                    headers: { 'Content-Disposition': { schema: { type: 'string' } }, 'X-Request-Id': { schema: { type: 'string', format: 'uuid' } } }
                },
                errors: [429]
            })
        }
    }
};
