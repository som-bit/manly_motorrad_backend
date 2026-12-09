import { CustomOrder } from '../../models/custom-order.model.js';
import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { formatRupees } from './gst.js';
import { buyerFrom, invoiceSettings, invoiceView } from './invoice.service.js';
import { PdfDocument, pdfPage } from './pdf.js';

// Renders an issued invoice and a packing slip as PDF documents.
const rupees = paise => `Rs. ${formatRupees(paise)}`;
const istDate = date => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }).format(date);
const orderReference = id => String(id).slice(-8).toUpperCase();

function partyBlock(pdf, x, y, heading, value, width) {
    pdf.text(x, y, heading, { size: 8, bold: true });
    let line = y + 13;
    pdf.text(x, line, value.name ?? '-', { size: 10, bold: true });
    for (const text of [...value.addressLines, value.stateName && `State: ${value.stateName}${value.stateCode ? ` (${value.stateCode})` : ''}`,
        value.gstin && `GSTIN: ${value.gstin}`, value.phone && `Phone: ${value.phone}`, value.email].filter(Boolean)) {
        for (const wrapped of PdfDocument.wrap(text, width, 9)) {
            line += 12;
            pdf.text(x, line, wrapped, { size: 9 });
        }
    }
    return line;
}

export function invoicePdf(invoice) {
    const view = invoiceView(invoice);
    const pdf = new PdfDocument(`Invoice ${view.number}`);
    const margin = 40;
    const width = pdfPage.width - margin * 2;
    const taxed = view.lines.some(line => line.gstRatePercent);
    pdf.text(margin, 50, taxed ? 'TAX INVOICE' : 'INVOICE', { size: 16, bold: true });
    pdf.text(margin, 50, `No. ${view.number}`, { size: 10, align: 'right', width });
    pdf.text(margin, 64, `Date: ${istDate(invoice.issuedAt)}`, { size: 10, align: 'right', width });
    pdf.text(margin, 78, `${view.sourceType === 'order' ? 'Order' : 'Custom order'} ${orderReference(view.sourceId)}`, { size: 10, align: 'right', width });
    const sellerEnd = partyBlock(pdf, margin, 100, 'SOLD BY', view.seller, width / 2 - 10);
    const buyerEnd = partyBlock(pdf, margin + width / 2, 100, 'BILL AND SHIP TO', view.buyer, width / 2);
    let y = Math.max(sellerEnd, buyerEnd) + 24;
    pdf.text(margin, y, `Place of supply: ${view.buyer.stateName ?? 'Not stated'}${view.placeOfSupply ? ` (${view.placeOfSupply})` : ''}`, { size: 9 });
    y += 18;

    const columns = taxed
        ? [['Item', 0, 'left'], ['HSN/SAC', 220, 'left'], ['Qty', 270, 'right'], ['Rate', 330, 'right'], ['Taxable', 400, 'right'], ['GST', 455, 'right'], ['Amount', width, 'right']]
        : [['Item', 0, 'left'], ['HSN/SAC', 260, 'left'], ['Qty', 330, 'right'], ['Rate', 420, 'right'], ['Amount', width, 'right']];
    const cell = (label, offset, align, row, bold = false) => align === 'right'
        ? pdf.text(margin, row, label, { size: 9, bold, align: 'right', width: offset })
        : pdf.text(margin + offset, row, label, { size: 9, bold });
    pdf.line(margin, y - 12, margin + width, y - 12);
    for (const [label, offset, align] of columns) cell(label, offset, align, y, true);
    pdf.line(margin, y + 6, margin + width, y + 6);
    y += 20;
    for (const line of view.lines) {
        if (y > pdfPage.height - 160) {
            pdf.addPage();
            y = 60;
        }
        const description = PdfDocument.wrap(line.sku ? `${line.description} [${line.sku}]` : line.description, taxed ? 210 : 250, 9);
        const tax = line.cgstPaise + line.sgstPaise + line.igstPaise;
        const values = taxed
            ? [line.hsnCode ?? '-', String(line.quantity), formatRupees(line.unitPricePaise), formatRupees(line.taxablePaise),
                line.gstRatePercent ? `${line.gstRatePercent}%` : '-', formatRupees(line.amountPaise)]
            : [line.hsnCode ?? '-', String(line.quantity), formatRupees(line.unitPricePaise), formatRupees(line.amountPaise)];
        description.forEach((text, index) => pdf.text(margin, y + index * 11, text, { size: 9 }));
        values.forEach((value, index) => cell(value, columns[index + 1][1], columns[index + 1][2], y));
        if (line.discountPaise) pdf.text(margin, y + description.length * 11, `Discount ${formatRupees(line.discountPaise)}`, { size: 8 });
        if (taxed && tax) {
            pdf.text(margin + 220, y + 11, line.igstPaise ? `IGST ${formatRupees(line.igstPaise)}`
                : `CGST ${formatRupees(line.cgstPaise)} SGST ${formatRupees(line.sgstPaise)}`, { size: 8 });
        }
        y += Math.max(description.length, 2) * 11 + (line.discountPaise ? 10 : 0) + 6;
    }
    pdf.line(margin, y, margin + width, y);
    y += 16;
    const totals = [
        view.totals.discountPaise && ['Discount included', rupees(view.totals.discountPaise)],
        taxed && ['Taxable value', rupees(view.totals.taxablePaise)],
        taxed && view.totals.cgstPaise && ['CGST', rupees(view.totals.cgstPaise)],
        taxed && view.totals.sgstPaise && ['SGST', rupees(view.totals.sgstPaise)],
        taxed && view.totals.igstPaise && ['IGST', rupees(view.totals.igstPaise)]
    ].filter(Boolean);
    for (const [label, value] of totals) {
        pdf.text(margin + width - 220, y, label, { size: 9 });
        pdf.text(margin, y, value, { size: 9, align: 'right', width });
        y += 13;
    }
    pdf.text(margin + width - 220, y + 4, 'Total (incl. taxes)', { size: 11, bold: true });
    pdf.text(margin, y + 4, rupees(view.totals.totalPaise), { size: 11, bold: true, align: 'right', width });
    y += 34;
    if (view.couponCode) {
        pdf.text(margin, y, `Coupon applied: ${view.couponCode}`, { size: 9 });
        y += 14;
    }
    if (!view.seller.gstin) {
        pdf.text(margin, y, 'Seller GSTIN not configured.', { size: 8 });
        y += 12;
    }
    for (const text of PdfDocument.wrap(view.terms ?? '', width, 8)) {
        pdf.text(margin, y, text, { size: 8 });
        y += 11;
    }
    pdf.text(margin, pdfPage.height - 40, 'This is a computer-generated invoice and needs no signature.', { size: 8 });
    return pdf.toBuffer();
}

// A packing slip lists what goes in the box: no prices.
export async function packingSlipPdf(sourceType, id) {
    const source = sourceType === 'order'
        ? await Order.findOne({ ...checkoutOrderFilter, _id: id }).lean()
        : await CustomOrder.findOne({ _id: id }).lean();
    if (!source) throw new ApiError(404, sourceType === 'order' ? 'Order not found' : 'Custom order not found');
    const ready = sourceType === 'order' ? source.status === 'paid' : source.status !== 'canceled' && source.status !== 'awaiting_advance';
    if (!ready) throw new ApiError(409, 'Nothing to pack yet', [{ field: 'order', message: 'Nothing to pack yet', code: 'not_packable' }]);
    const settings = await invoiceSettings();
    const pdf = new PdfDocument(`Packing slip ${orderReference(source._id)}`);
    const margin = 40;
    const width = pdfPage.width - margin * 2;
    pdf.text(margin, 50, 'PACKING SLIP', { size: 16, bold: true });
    pdf.text(margin, 50, `${sourceType === 'order' ? 'Order' : 'Custom order'} ${orderReference(source._id)}`, { size: 10, align: 'right', width });
    pdf.text(margin, 64, `Date: ${istDate(new Date())}`, { size: 10, align: 'right', width });
    const fromEnd = partyBlock(pdf, margin, 100, 'FROM', settings.seller, width / 2 - 10);
    const toEnd = partyBlock(pdf, margin + width / 2, 100, 'SHIP TO', buyerFrom(source.deliveryAddress, null), width / 2);
    let y = Math.max(fromEnd, toEnd) + 30;
    pdf.text(margin, y, 'Item', { size: 9, bold: true });
    pdf.text(margin + 330, y, 'SKU', { size: 9, bold: true });
    pdf.text(margin, y, 'Qty', { size: 9, bold: true, align: 'right', width });
    pdf.line(margin, y + 6, margin + width, y + 6);
    y += 22;
    const products = sourceType === 'order'
        ? new Map((await Product.find({ _id: { $in: source.items.map(item => item.product) } }).select('sku').lean())
            .map(product => [String(product._id), product.sku ?? '-']))
        : new Map();
    const rows = sourceType === 'order'
        ? source.items.map(item => [item.name, products.get(String(item.product)) ?? '-', item.quantity])
        : [[`Custom ${source.part} for ${source.bike.modelName} ${source.bike.year}`, '-', 1]];
    for (const [name, sku, quantity] of rows) {
        if (y > pdfPage.height - 80) {
            pdf.addPage();
            y = 60;
        }
        const wrapped = PdfDocument.wrap(name, 320, 10);
        wrapped.forEach((text, index) => pdf.text(margin, y + index * 12, text, { size: 10 }));
        pdf.text(margin + 330, y, sku, { size: 10 });
        pdf.text(margin, y, String(quantity), { size: 10, align: 'right', width });
        y += wrapped.length * 12 + 8;
    }
    pdf.line(margin, y, margin + width, y);
    pdf.text(margin, y + 18, `Total items: ${rows.reduce((sum, row) => sum + row[2], 0)}`, { size: 10, bold: true });
    return pdf.toBuffer();
}
