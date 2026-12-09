import { arrayOf, binary, cursorParams, isoDate, nullable, object, objectId, op, pathParam, queryParam, ref } from '../helpers.js';

const text = { type: 'string' };
const money = { type: 'integer' };
const party = object({
    name: nullable(text), gstin: nullable(text), addressLines: arrayOf(text), stateCode: nullable(text),
    stateName: nullable(text), email: nullable(text), phone: nullable(text)
});
const unavailable = [409, 'errors[0].code is invoice_unavailable: the order is not paid (or the custom order not fully paid)'];
const pdf = binary(['application/pdf'], 'PDF download (Content-Disposition: attachment)');
const invoiceData = object({ invoice: ref('Invoice') });
const issueNote = 'Issues the invoice on first request; later requests return the same invoice. Numbers run per Indian financial year without gaps: PREFIX/2026-27/000001.';

const invoicePaths = (base, param, auth, tag, summaryPrefix) => ({
    [`${base}/{${param}}/invoice`]: {
        get: op({ tag, auth, summary: `${summaryPrefix} invoice`, description: issueNote, params: [pathParam(param)], data: invoiceData, errors: [unavailable] })
    },
    [`${base}/{${param}}/invoice/pdf`]: {
        get: op({ tag, auth, summary: `${summaryPrefix} invoice PDF`, description: issueNote, params: [pathParam(param)], raw: pdf, errors: [unavailable] })
    }
});
const slip = (base, param) => ({
    [`${base}/{${param}}/packing-slip`]: {
        get: op({
            tag: 'Owner', auth: 'owner', summary: 'Packing slip PDF', description: 'Items, SKUs, quantities and the ship-to address; no prices.',
            params: [pathParam(param)], raw: pdf, errors: [[409, 'errors[0].code is not_packable']]
        })
    }
});

export default {
    schemas: {
        Invoice: object({
            id: objectId, number: text, financialYear: text, sourceType: { type: 'string', enum: ['order', 'custom_order'] }, sourceId: objectId,
            issuedAt: isoDate, currency: { type: 'string', enum: ['INR'] }, pricesIncludeTax: { type: 'boolean', enum: [true] },
            seller: party, buyer: party, placeOfSupply: nullable({ ...text, description: 'GST state code of the buyer, null when unknown' }),
            intraState: { type: 'boolean', description: 'true splits tax into CGST and SGST; false uses IGST' }, couponCode: nullable(text),
            lines: arrayOf(object({
                description: text, sku: nullable(text), hsnCode: nullable(text), quantity: { type: 'integer' }, unitPricePaise: money,
                discountPaise: money, amountPaise: { ...money, description: 'Tax-inclusive, after discount' }, taxablePaise: money,
                gstRatePercent: nullable({ type: 'number' }), cgstPaise: money, sgstPaise: money, igstPaise: money
            })),
            totals: object({ discountPaise: money, taxablePaise: money, cgstPaise: money, sgstPaise: money, igstPaise: money, totalPaise: money }),
            terms: nullable(text)
        }),
        InvoiceSettings: object({
            legalName: nullable({ ...text, maxLength: 200 }), gstin: nullable({ type: 'string', pattern: '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' }),
            addressLines: { ...arrayOf({ ...text, maxLength: 200 }), maxItems: 5 }, stateCode: nullable({ type: 'string', pattern: '^[0-9]{2}$' }),
            email: nullable(text), phone: nullable({ ...text, maxLength: 20 }), hsnCode: nullable({ type: 'string', pattern: '^[0-9]{4,8}$' }),
            shippingSac: nullable({ type: 'string', pattern: '^[0-9]{4,8}$' }),
            gstRatePercent: nullable({ type: 'number', enum: [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28], description: 'null issues invoices without a tax breakdown' }),
            prefix: { type: 'string', pattern: '^[A-Z0-9]{1,8}$' }, terms: nullable({ ...text, maxLength: 1000 })
        })
    },
    paths: {
        ...invoicePaths('/api/users/me/orders', 'orderId', 'customer', 'Customer', 'Order'),
        ...invoicePaths('/api/users/me/custom-orders', 'customOrderId', 'customer', 'Customer', 'Custom order'),
        ...invoicePaths('/api/owner/orders', 'orderId', 'owner', 'Owner', 'Order'),
        ...invoicePaths('/api/owner/custom-orders', 'customOrderId', 'owner', 'Owner', 'Custom order'),
        ...slip('/api/owner/orders', 'orderId'),
        ...slip('/api/owner/custom-orders', 'customOrderId'),
        '/api/owner/invoices': {
            get: op({
                tag: 'Owner', auth: 'owner', summary: 'Issued invoices', description: 'Newest first; from and to filter the issue time.',
                params: [queryParam('from', isoDate), queryParam('to', isoDate), ...cursorParams(100)],
                data: object({
                    invoices: arrayOf(object({
                        id: objectId, number: text, sourceType: { type: 'string', enum: ['order', 'custom_order'] }, sourceId: objectId,
                        issuedAt: isoDate, buyerName: nullable(text),
                        totals: object({ discountPaise: money, taxablePaise: money, cgstPaise: money, sgstPaise: money, igstPaise: money, totalPaise: money })
                    })),
                    nextCursor: nullable(text)
                })
            })
        }
    },
    patch(spec) {
        const schemas = spec.components.schemas;
        schemas.OwnerSettings.properties.invoice = ref('InvoiceSettings');
        if (!schemas.OwnerSettings.required.includes('invoice')) schemas.OwnerSettings.required.push('invoice');
        const patchBody = spec.paths['/api/owner/settings'].patch.requestBody.content['application/json'].schema;
        patchBody.properties.invoice = { ...object(schemas.InvoiceSettings.properties, []), description: 'Only the fields sent change.' };
    }
};
