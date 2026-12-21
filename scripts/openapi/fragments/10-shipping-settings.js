import { arrayOf, nullable, object, ref } from '../helpers.js';

const pincode = { type: 'string', pattern: '^[1-9][0-9]{5}$' };
const properties = {
    priceMode: nullable({ type: 'string', enum: ['final_inr', null], description: 'final_inr: listed prices are final, in INR.' }),
    flatShippingPaise: nullable({ type: 'integer', minimum: 0, maximum: 10000000, description: 'Flat shipping charge in paise; 0 is free shipping.' }),
    serviceablePincodes: {
        description: '"ALL_INDIA", the six-digit PIN codes the store ships to, or null.',
        oneOf: [nullable({ type: 'string', enum: ['ALL_INDIA', null] }), { ...arrayOf(pincode), minItems: 1, maxItems: 1000 }]
    }
};

export default {
    schemas: {
        ShippingSettings: object(properties, Object.keys(properties), {
            description: 'The values checkout uses now. null means unset or malformed, and checkout quotes are unavailable.'
        })
    },
    patch(spec) {
        const settings = spec.components.schemas.OwnerSettings;
        settings.properties.shipping = ref('ShippingSettings');
        if (!settings.required.includes('shipping')) settings.required.push('shipping');
        const body = spec.paths['/api/owner/settings'].patch.requestBody.content['application/json'].schema;
        body.properties.shipping = {
            ...object(properties, []),
            description: 'Only the fields sent change. A saved value overrides its CHECKOUT_* environment variable; null removes the saved value.'
        };
    }
};
