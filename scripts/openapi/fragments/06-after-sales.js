import { arrayOf, binary, cursorParams, isoDate, nullable, object, objectId, op, pathParam, queryParam, ref, slug } from '../helpers.js';

const text = { type: 'string' };
const kinds = ['cancellation', 'return', 'exchange', 'warranty'];
const reasons = ['changed_mind', 'ordered_by_mistake', 'damaged', 'damaged_in_transit', 'defective', 'wrong_item', 'not_as_described', 'fitment_issue', 'other'];
// Customers cannot open returns (policy); kind return stays in responses for requests made earlier.
const customerKinds = kinds.filter(kind => kind !== 'return');
const statuses = ['requested', 'approved', 'rejected', 'received', 'completed', 'withdrawn'];
const refundStatuses = ['pending', 'processed', 'failed'];
const methods = ['razorpay', 'bank_transfer', 'other'];
const sourceType = { type: 'string', enum: ['order', 'custom_order'] };

const refund = owner => object({
    id: objectId, sourceType, sourceId: objectId, requestId: nullable(objectId), amountPaise: { type: 'integer', minimum: 1 },
    method: { type: 'string', enum: methods }, status: { type: 'string', enum: refundStatuses }, reference: nullable(text),
    ...(owner && { note: nullable(text) }), processedAt: nullable(isoDate), createdAt: isoDate, updatedAt: isoDate
});
const requestFields = owner => ({
    id: objectId, kind: { type: 'string', enum: kinds }, orderId: objectId, status: { type: 'string', enum: statuses },
    reason: { type: 'string', enum: reasons }, details: nullable(text),
    items: arrayOf(object({ name: text, slug, quantity: { type: 'integer', minimum: 1 } })),
    returnShippingPaidBy: nullable({ type: 'string', enum: ['shop', 'customer'], description: 'Only on return requests made before the no-returns policy; null otherwise' }),
    packagingAcknowledged: nullable({ type: 'boolean', description: 'Only on return requests made before the no-returns policy; null otherwise' }),
    photoIds: arrayOf(objectId), resolutionNote: nullable(text),
    timeline: arrayOf(object({ status: { type: 'string', enum: statuses }, at: isoDate })),
    ...(owner && { restocked: { type: 'boolean' } }), createdAt: isoDate, updatedAt: isoDate
});
const detail = owner => object({ ...requestFields(owner), refunds: arrayOf(ref(owner ? 'OwnerRefund' : 'CustomerRefund')) });
const listOf = (key, schema) => object({ [key]: arrayOf(schema), nextCursor: nullable(text) });
const listParams = [queryParam('kind', { type: 'string', enum: kinds }), queryParam('status', { type: 'string', enum: statuses }), ...cursorParams(100)];
const transitionError = [409, 'errors[0].code is invalid_transition, order_shipped (cancellation approval) or not_restockable'];
const photo = binary(['image/jpeg', 'image/png', 'image/webp'], 'The photo bytes');
const ownerWrite = (summary, options) => op({ tag: 'Owner', auth: 'owner', write: true, summary, ...options });

const reviewExtras = {
    verifiedPurchase: { type: 'boolean', description: 'The author had a paid, uncanceled order for the product when last saving the review' },
    ownerReply: nullable(object({ text, repliedAt: isoDate }))
};
const ownerReview = object({
    id: objectId, authorName: nullable(text), rating: { type: 'integer', minimum: 1, maximum: 5 }, comment: nullable(text),
    ...reviewExtras, createdAt: isoDate, updatedAt: isoDate, status: { type: 'string', enum: ['published', 'hidden'] },
    product: nullable(object({ id: objectId, name: text, slug }))
});

export default {
    replace: ['/api/users/me/orders/{orderId}/return-eligibility', '/api/users/me/orders/{orderId}/returns', '/api/users/me/returns', '/api/users/me/returns/{requestId}'],
    schemas: {
        CustomerRefund: refund(false),
        OwnerRefund: refund(true),
        CustomerAfterSalesRequest: detail(false),
        OwnerAfterSalesRequest: detail(true),
        OwnerReview: ownerReview
    },
    paths: {
        '/api/users/me/orders/{orderId}/after-sales': {
            post: op({
                tag: 'Customer', auth: 'customer', write: true, summary: 'Request a cancellation, exchange or warranty claim',
                description: 'JSON, or multipart/form-data when attaching photos (field photos, at most 5 JPEG, PNG or WebP images of 4 MiB). ' +
                    'In multipart, items is a JSON string. A cancellation covers the whole order and is open until the order ships; ' +
                    'exchanges are open for the store return window after delivery; warranty claims need a photo and a product under warranty. ' +
                    'The shop does not accept customer returns: kind return answers 409 returns_not_accepted. A parcel that never arrives is refunded by the owner. ' +
                    'One open request per order. Rate limited.',
                params: [pathParam('orderId')],
                body: object({
                    kind: { type: 'string', enum: customerKinds }, reason: { type: 'string', enum: reasons }, details: { ...text, maxLength: 2000 },
                    items: { ...arrayOf(object({ slug, quantity: { type: 'integer', minimum: 1 } })), minItems: 1, maxItems: 50, description: 'Omit for every item; not allowed for cancellations' }
                }, ['kind', 'reason']),
                status: 201, data: object({ request: ref('CustomerAfterSalesRequest') }),
                errors: [[409, 'errors[0].code is returns_not_accepted, order_not_paid, order_canceled, order_shipped, order_not_delivered, return_window_closed, warranty_not_covered or request_open'], 429]
            })
        },
        '/api/users/me/after-sales': {
            get: op({ tag: 'Customer', auth: 'customer', summary: 'My after-sales requests', params: listParams, data: listOf('requests', object(requestFields(false))) })
        },
        '/api/users/me/after-sales/{requestId}': {
            get: op({ tag: 'Customer', auth: 'customer', summary: 'One of my after-sales requests', params: [pathParam('requestId')], data: object({ request: ref('CustomerAfterSalesRequest') }) })
        },
        '/api/users/me/after-sales/{requestId}/withdraw': {
            post: op({
                tag: 'Customer', auth: 'customer', write: true, summary: 'Withdraw a request', description: 'Only while it is still requested. Send no body.',
                params: [pathParam('requestId')], data: object({ request: ref('CustomerAfterSalesRequest') }), errors: [[409, 'errors[0].code is invalid_transition']]
            })
        },
        '/api/users/me/after-sales/{requestId}/photos/{photoId}': {
            get: op({ tag: 'Customer', auth: 'customer', summary: 'A photo of my request', params: [pathParam('requestId'), pathParam('photoId')], raw: photo })
        },
        '/api/users/me/refunds': {
            get: op({ tag: 'Customer', auth: 'customer', summary: 'My refunds', params: cursorParams(100), data: listOf('refunds', ref('CustomerRefund')) })
        },
        '/api/owner/after-sales': {
            get: op({ tag: 'Owner', auth: 'owner', summary: 'After-sales requests', description: 'Newest first.', params: listParams, data: listOf('requests', object(requestFields(true))) })
        },
        '/api/owner/after-sales/{requestId}': {
            get: op({ tag: 'Owner', auth: 'owner', summary: 'One after-sales request', params: [pathParam('requestId')], data: object({ request: ref('OwnerAfterSalesRequest') }) })
        },
        '/api/owner/after-sales/{requestId}/photos/{photoId}': {
            get: op({ tag: 'Owner', auth: 'owner', summary: 'A photo of a request', params: [pathParam('requestId'), pathParam('photoId')], raw: photo })
        },
        '/api/owner/after-sales/{requestId}/decision': {
            post: ownerWrite('Approve or reject a request', {
                description: 'Rejecting needs a note. Approving a cancellation completes it at once: the order is voided, its stock returns to the shelf and a pending refund of the refundable balance is recorded.',
                params: [pathParam('requestId')], body: object({ decision: { type: 'string', enum: ['approve', 'reject'] }, note: { ...text, maxLength: 1000 } }, ['decision']),
                data: object({ request: ref('OwnerAfterSalesRequest') }), errors: [transitionError]
            })
        },
        '/api/owner/after-sales/{requestId}/receive': {
            post: ownerWrite('Mark returned goods received', {
                description: 'For approved exchanges and warranty claims, and any return requested before the no-returns policy. restock puts returns and exchanges back on the shelf.',
                params: [pathParam('requestId')], body: object({ restock: { type: 'boolean' } }),
                data: object({ request: ref('OwnerAfterSalesRequest') }), errors: [transitionError]
            })
        },
        '/api/owner/after-sales/{requestId}/complete': {
            post: ownerWrite('Complete a received request', {
                params: [pathParam('requestId')], body: object({ note: { ...text, maxLength: 1000 } }, []),
                data: object({ request: ref('OwnerAfterSalesRequest') }), errors: [transitionError]
            })
        },
        '/api/owner/refunds': {
            get: op({
                tag: 'Owner', auth: 'owner', summary: 'Refunds', description: 'sourceId needs sourceType.',
                params: [queryParam('status', { type: 'string', enum: refundStatuses }), queryParam('sourceType', sourceType), queryParam('sourceId', objectId), ...cursorParams(100)],
                data: listOf('refunds', ref('OwnerRefund'))
            }),
            post: ownerWrite('Record a refund', {
                description: 'Records a refund paid outside the API, for example from the Razorpay dashboard. Pending and processed refunds together never exceed the amount paid. requestId is only for order refunds and must belong to the order.',
                body: object({
                    sourceType, sourceId: objectId, requestId: objectId, amountPaise: { type: 'integer', minimum: 1 },
                    method: { type: 'string', enum: methods }, status: { type: 'string', enum: ['pending', 'processed'] },
                    reference: nullable({ ...text, maxLength: 100 }), note: nullable({ ...text, maxLength: 1000 })
                }, ['sourceType', 'sourceId', 'amountPaise', 'method', 'status']),
                status: 201, data: object({ refund: ref('OwnerRefund') }),
                errors: [[409, 'errors[0].code is refund_exceeds_paid or not_refundable']]
            })
        },
        '/api/owner/refunds/{refundId}': {
            patch: ownerWrite('Update a refund', {
                description: 'A pending refund becomes processed or failed; a failed refund no longer counts against the amount paid. Reference and note can change at any time.',
                params: [pathParam('refundId')],
                body: object({ status: { type: 'string', enum: ['processed', 'failed'] }, reference: nullable({ ...text, maxLength: 100 }), note: nullable({ ...text, maxLength: 1000 }) }, [], { minProperties: 1 }),
                data: object({ refund: ref('OwnerRefund') }), errors: [[409, 'errors[0].code is refund_settled']]
            })
        },
        '/api/owner/reviews': {
            get: op({
                tag: 'Owner', auth: 'owner', summary: 'Reviews for moderation', description: 'Newest first, hidden ones included.',
                params: [queryParam('status', { type: 'string', enum: ['published', 'hidden'] }), queryParam('productId', objectId),
                    queryParam('rating', { type: 'integer', minimum: 1, maximum: 5 }), queryParam('verified', { type: 'boolean' }), ...cursorParams(100)],
                data: listOf('reviews', ref('OwnerReview'))
            })
        },
        '/api/owner/reviews/{reviewId}': {
            patch: ownerWrite('Moderate or reply to a review', {
                description: 'hidden reviews leave the public list and its rating summary. reply null removes the reply.',
                params: [pathParam('reviewId')],
                body: object({ status: { type: 'string', enum: ['published', 'hidden'] }, reply: nullable({ ...text, minLength: 1, maxLength: 1000 }) }, [], { minProperties: 1 }),
                data: object({ review: ref('OwnerReview') }),
                errors: [[409, 'errors[0].code is review_deleted_by_author: the author deleted this hidden review, so it cannot be published']]
            })
        }
    },
    patch(spec) {
        const schemas = spec.components.schemas;
        const addReviewFields = schema => {
            Object.assign(schema.properties, reviewExtras);
            for (const key of Object.keys(reviewExtras)) if (!schema.required.includes(key)) schema.required.push(key);
        };
        addReviewFields(schemas.ProductReview);
        const own = spec.paths['/api/users/me/reviews/{slug}'];
        for (const method of ['get', 'put']) addReviewFields(own[method].responses['200'].content['application/json'].schema.properties.data.properties.review);
        own.put.responses['429'] = { ...own.put.responses['404'], description: 'Too many review saves' };
        own.delete.responses['409'] = { ...own.put.responses['409'], description: 'The review changed concurrently; retry the request.' };
        const list = spec.paths['/api/catalog/products/{slug}/reviews'].get;
        if (!list.parameters.some(param => param.name === 'verified')) {
            list.parameters.push(queryParam('verified', { type: 'boolean' }, 'true lists only verified-purchase reviews'));
        }
        list.description = 'Published reviews only; hidden reviews are left out of the list and the summary.';

        schemas.OwnerSettings.properties.returnWindowDays = { type: 'integer', minimum: 0, maximum: 365, description: 'Days after delivery during which exchanges can be requested (customer returns are not accepted)' };
        if (!schemas.OwnerSettings.required.includes('returnWindowDays')) schemas.OwnerSettings.required.push('returnWindowDays');
        const settingsBody = spec.paths['/api/owner/settings'].patch.requestBody.content['application/json'].schema;
        settingsBody.properties.returnWindowDays = schemas.OwnerSettings.properties.returnWindowDays;

        const fulfillment = spec.paths['/api/owner/orders/{orderId}/fulfillment'].patch.responses['409'];
        if (fulfillment && !fulfillment.description.includes('order_canceled')) fulfillment.description += ' order_canceled: the order was canceled after payment.';
    }
};
