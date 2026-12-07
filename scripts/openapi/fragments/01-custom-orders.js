import { arrayOf, isoDate, nullable, object, op, pathParam, queryParam, ref } from '../helpers.js';

const statuses = ['awaiting_advance', 'accepted', 'in_production', 'quality_check', 'ready_for_dispatch', 'shipped', 'delivered', 'canceled'];
const ownerCustomOrder = object({ customOrder: ref('OwnerCustomOrder') });
const id = [pathParam('customOrderId')];

export default {
    schemas: {
        CustomOrderTimelineEntry: object({ status: { type: 'string', enum: statuses }, at: isoDate }),
        CustomOrderCancellation: object({
            reason: { type: 'string', maxLength: 500 },
            canceledBy: { type: 'string', enum: ['owner', 'customer'] },
            canceledAt: isoDate,
            refundDuePaise: { type: 'integer', minimum: 0, description: 'Paid stages at cancellation; refunds are recorded through the refunds API.' }
        }),
        CustomOrderNote: object({ id: { type: 'string' }, text: { type: 'string' }, createdAt: isoDate })
    },
    paths: {
        '/api/owner/custom-orders/{customOrderId}/notes': {
            post: op({
                tag: 'Owner', summary: 'Add a private note to a custom order', auth: 'owner', write: true, params: id,
                description: 'Notes are visible only to the owner. At most 200 per order (409 too_many_notes).',
                body: object({ text: { type: 'string', minLength: 1, maxLength: 2000 } }),
                data: ownerCustomOrder, errors: [[409, 'errors[0].code is too_many_notes']]
            })
        },
        '/api/owner/custom-orders/{customOrderId}/cancel': {
            post: op({
                tag: 'Owner', summary: 'Cancel a custom order', auth: 'owner', write: true, params: id,
                description: 'Allowed until the order ships. Canceling again returns 200 unchanged. Paid stages become cancellation.refundDuePaise. A stage that is creating a provider order or authorized but not captured blocks cancellation (409 payment_in_progress).',
                body: object({ reason: { type: 'string', minLength: 1, maxLength: 500 } }),
                data: ownerCustomOrder,
                errors: [[409, 'errors[0].code is order_not_cancelable, payment_in_progress or custom_order_changed']]
            })
        }
    },
    patch(spec) {
        const schemas = spec.components.schemas;
        for (const name of ['CustomOrder', 'OwnerCustomOrder']) {
            const schema = schemas[name];
            schema.properties.timeline = { ...arrayOf(ref('CustomOrderTimelineEntry')), description: 'Statuses reached, oldest first. Empty for orders created before history was kept.' };
            schema.properties.cancellation = nullable({ ...ref('CustomOrderCancellation') });
            for (const key of ['timeline', 'cancellation']) if (!schema.required.includes(key)) schema.required.push(key);
        }
        schemas.OwnerCustomOrder.properties.notes = arrayOf(ref('CustomOrderNote'));
        if (!schemas.OwnerCustomOrder.required.includes('notes')) schemas.OwnerCustomOrder.required.push('notes');
        const list = spec.paths['/api/owner/custom-orders'].get;
        if (!list.parameters.some(param => param.name === 'q')) {
            list.parameters.splice(2, 0, queryParam('q', { type: 'string', minLength: 1, maxLength: 100 }, 'Case-insensitive literal match on the part or bike model.'));
        }
    }
};
