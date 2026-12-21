import { arrayOf, cursorParams, isoDate, nullable, object, objectId, op, pathParam, queryParam, ref } from '../helpers.js';

const couponCode = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$', description: 'Case-insensitive; stored uppercase.' };
const couponErrors = 'errors[0].code is coupon_invalid, coupon_not_started, coupon_expired, coupon_exhausted, coupon_already_used, coupon_min_subtotal or coupon_not_applicable';
const mutable = {
    description: nullable({ type: 'string', maxLength: 200 }),
    maxDiscountPaise: nullable({ type: 'integer', minimum: 1, description: 'Percent coupons only' }),
    minSubtotalPaise: { type: 'integer', minimum: 0 },
    startsAt: nullable(isoDate), expiresAt: nullable(isoDate),
    usageLimit: nullable({ type: 'integer', minimum: 1, description: 'Total uses; null is unlimited' }),
    perCustomerLimit: nullable({ type: 'integer', minimum: 1, description: 'Default 1; null is unlimited' }),
    eligibleProductIds: { ...arrayOf(objectId), maxItems: 200 },
    eligibleCategoryIds: { ...arrayOf(objectId), maxItems: 200, description: 'With both lists empty the coupon applies to every line.' },
    active: { type: 'boolean' }, public: { type: 'boolean', description: 'Listed on GET /api/checkout/offers' }
};
const coupon = object({
    id: objectId, code: { type: 'string' }, description: nullable({ type: 'string' }), kind: { type: 'string', enum: ['percent', 'fixed'] },
    value: { type: 'integer' }, maxDiscountPaise: nullable({ type: 'integer' }), minSubtotalPaise: { type: 'integer' },
    startsAt: nullable(isoDate), expiresAt: nullable(isoDate), usageLimit: nullable({ type: 'integer' }), perCustomerLimit: nullable({ type: 'integer' }),
    usedCount: { type: 'integer', description: 'Unpaid and paid orders holding a use; canceled orders give theirs back.' },
    eligibleProductIds: arrayOf(objectId), eligibleCategoryIds: arrayOf(objectId), active: { type: 'boolean' }, public: { type: 'boolean' },
    redemptions: object({ paidOrders: { type: 'integer' }, discountPaise: { type: 'integer' }, revenuePaise: { type: 'integer' } }),
    createdAt: isoDate, updatedAt: isoDate
});
coupon.required = coupon.required.filter(key => key !== 'redemptions');

const owner = (summary, extra) => op({ tag: 'Owner', summary, auth: 'owner', ...extra });

export default {
    schemas: { Coupon: coupon },
    paths: {
        '/api/owner/coupons': {
            get: owner('Coupons', {
                params: [queryParam('active', { type: 'string', enum: ['true', 'false'] }), ...cursorParams(100)],
                data: object({ coupons: arrayOf(ref('Coupon')), nextCursor: nullable({ type: 'string' }) })
            }),
            post: owner('Create a coupon', {
                write: true,
                description: 'percent: value 1-100, optionally capped by maxDiscountPaise. fixed: value in paise (at least 100). Code, kind and value cannot change later.',
                body: object({ code: couponCode, kind: { type: 'string', enum: ['percent', 'fixed'] }, value: { type: 'integer', minimum: 1 }, ...mutable },
                    ['code', 'kind', 'value']),
                status: 201, data: object({ coupon: ref('Coupon') }), errors: [[409, 'errors[0].code is coupon_exists']]
            })
        },
        '/api/owner/coupons/{couponId}': {
            get: owner('Coupon with redemption totals', { params: [pathParam('couponId')], data: object({ coupon: ref('Coupon') }) }),
            patch: owner('Update a coupon', {
                write: true, params: [pathParam('couponId')], body: { ...object(mutable, []), minProperties: 1 },
                data: object({ coupon: ref('Coupon') })
            }),
            delete: owner('Delete a coupon that was never used', {
                write: true, params: [pathParam('couponId')], data: object({ id: objectId }),
                description: 'Allowed only when usedCount is 0 and no order, even a canceled one, cites the code. Otherwise deactivate it with PATCH active=false.',
                errors: [[409, 'errors[0].code is coupon_used']]
            })
        },
        '/api/checkout/offers': {
            get: op({
                tag: 'Store', summary: 'Live public offers',
                data: object({ offers: arrayOf(object({
                    code: { type: 'string' }, description: nullable({ type: 'string' }), kind: { type: 'string', enum: ['percent', 'fixed'] },
                    value: { type: 'integer' }, maxDiscountPaise: nullable({ type: 'integer' }), minSubtotalPaise: { type: 'integer' },
                    expiresAt: nullable(isoDate), restricted: { type: 'boolean', description: 'Applies to some products or categories only' }
                })) })
            })
        }
    },
    patch(spec) {
        const schemas = spec.components.schemas;
        for (const name of ['CheckoutQuoteInput', 'CheckoutPaymentInput']) {
            schemas[name].properties.couponCode = nullable({ ...couponCode, description: 'Validated server-side; a rejected code returns 409 with its reason.' });
        }
        for (const path of ['/api/users/me/checkout/quote', '/api/users/me/checkout/payment', '/api/cart/quote']) {
            const operation = spec.paths[path].post;
            const conflict = operation.responses['409'];
            const note = `Coupon rejections: ${couponErrors}.`;
            if (conflict && !conflict.description.includes('coupon_invalid')) conflict.description += ` ${note}`;
            if (!conflict) operation.responses['409'] = { ...operation.responses['404'], description: note };
            operation.responses['429'] = {
                ...operation.responses['404'],
                description: 'Too many requests. Requests carrying a couponCode share a stricter per-client limit.'
            };
        }
        const guest = spec.paths['/api/cart/quote'].post.requestBody.content['application/json'].schema;
        guest.properties.couponCode = nullable({ ...couponCode });
        for (const name of ['OrderSummary', 'CustomerOrder', 'OwnerOrder', 'OwnerOrderDetail']) {
            const schema = schemas[name];
            const target = schema.properties ? schema : schema.allOf?.find(part => part.properties?.subtotalPaise);
            if (!target) continue;
            target.properties.discountPaise = { type: 'integer', minimum: 0 };
            target.properties.couponCode = nullable({ type: 'string' });
            if (target.required) for (const key of ['discountPaise', 'couponCode']) if (!target.required.includes(key)) target.required.push(key);
        }
    }
};
