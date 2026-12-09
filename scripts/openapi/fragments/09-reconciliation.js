import { isoDate, nullable } from '../helpers.js';

const flag = {
    reconciliationRequired: { type: 'boolean', description: 'True when a payment needs the owner to check it against Razorpay.' },
    reconciliationRequiredAt: nullable({ ...isoDate, description: 'When the payment was flagged; null when it is not.' })
};
const filter = {
    name: 'reconciliationRequired', in: 'query', required: false,
    description: 'true lists only orders whose payment needs checking, false only the rest. Any other value is a 400.',
    schema: { type: 'string', enum: ['true', 'false'] }
};

export default {
    paths: {},
    patch(spec) {
        for (const name of ['OwnerOrder', 'OwnerOrderDetail']) {
            const schema = spec.components.schemas[name];
            Object.assign(schema.properties, flag);
            for (const key of Object.keys(flag)) if (!schema.required.includes(key)) schema.required.push(key);
        }
        const parameters = spec.paths['/api/owner/orders'].get.parameters;
        if (!parameters.some(parameter => parameter.name === filter.name)) parameters.push(filter);
        const customParameters = spec.paths['/api/owner/custom-orders'].get.parameters;
        if (!customParameters.some(parameter => parameter.name === filter.name)) {
            customParameters.push({ ...filter, description: 'true lists only custom orders whose payment needs checking, false only the rest. Any other value is a 400.' });
        }
        const data = spec.paths['/api/owner/dashboard'].get.responses['200'].content['application/json'].schema.properties.data;
        data.properties.needsAttention = {
            type: 'object', additionalProperties: false, required: ['reconciliationRequired'],
            description: 'Work waiting for the owner.',
            properties: {
                reconciliationRequired: {
                    type: 'integer', minimum: 0,
                    description: 'Orders plus custom orders whose payment needs checking. List them with reconciliationRequired=true on GET /api/owner/orders and GET /api/owner/custom-orders.'
                }
            }
        };
        if (!data.required.includes('needsAttention')) data.required.push('needsAttention');
    }
};
