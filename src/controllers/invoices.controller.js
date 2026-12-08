import { invoiceFor, invoiceView, listInvoices } from '../services/invoices/invoice.service.js';
import { invoicePdf, packingSlipPdf } from '../services/invoices/invoice-pdf.service.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { pageLimit } from '../utils/cursor-page.js';
import { invalid, objectIdParam, parseTimestamp, queryKeys } from '../utils/request-validation.js';

const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));

function sendPdf(res, bytes, filename) {
    res.setHeader('Content-Type', 'application/pdf');
    res.set({
        'Content-Disposition': `attachment; filename="${filename}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store'
    });
    res.send(bytes);
}

const fileName = number => `invoice-${number.replace(/[^A-Za-z0-9-]/g, '-')}.pdf`;

// sourceType: order | custom_order; param: the route parameter with its ID.
// owner: true reads any customer's record; otherwise the signed-in customer's.
function invoiceHandlers(sourceType, param, owner) {
    const ids = req => [objectIdParam(req.params[param], param), owner ? null : req.user._id];
    return {
        json: asyncHandler(async (req, res) => {
            queryKeys(req.query, []);
            return respond(res, { invoice: invoiceView(await invoiceFor(sourceType, ...ids(req))) });
        }),
        pdf: asyncHandler(async (req, res) => {
            queryKeys(req.query, []);
            const invoice = await invoiceFor(sourceType, ...ids(req));
            return sendPdf(res, invoicePdf(invoice), fileName(invoice.number));
        })
    };
}

export const customerOrderInvoice = invoiceHandlers('order', 'orderId', false);
export const customerCustomOrderInvoice = invoiceHandlers('custom_order', 'customOrderId', false);
export const ownerOrderInvoice = invoiceHandlers('order', 'orderId', true);
export const ownerCustomOrderInvoice = invoiceHandlers('custom_order', 'customOrderId', true);

function packingSlip(sourceType, param) {
    return asyncHandler(async (req, res) => {
        queryKeys(req.query, []);
        const id = objectIdParam(req.params[param], param);
        return sendPdf(res, await packingSlipPdf(sourceType, id), `packing-slip-${id.slice(-8)}.pdf`);
    });
}
export const ownerOrderPackingSlip = packingSlip('order', 'orderId');
export const ownerCustomOrderPackingSlip = packingSlip('custom_order', 'customOrderId');

function dateParam(value, field) {
    if (value === undefined) return undefined;
    const parsed = parseTimestamp(value);
    if (!parsed) invalid(field, 'Use an ISO timestamp with a time zone');
    return parsed;
}

export const listOwnerInvoices = asyncHandler(async (req, res) => {
    const { from, to, cursor } = queryKeys(req.query, ['from', 'to', 'cursor', 'limit']);
    const range = { from: dateParam(from, 'from'), to: dateParam(to, 'to') };
    if (range.from && range.to && range.to <= range.from) invalid('to', 'Must be after from');
    return respond(res, await listInvoices({ ...range, cursor, limit: pageLimit(req.query.limit, 100, 30) }));
});
