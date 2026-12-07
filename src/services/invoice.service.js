import mongoose from 'mongoose';
import { Counter } from '../models/counter.model.js';
import { CustomOrder, settledStageStates } from '../models/custom-order.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Order, checkoutOrderFilter } from '../models/orders.model.js';
import { Product } from '../models/product.models.js';
import { StoreSettings } from '../models/store-settings.model.js';
import { User } from '../models/user.model.js';
import { ApiError } from '../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../utils/cursor-page.js';
import { allocate, financialYear, formatRupees, gstStateCode, gstStates, taxBreakdown } from '../utils/gst.js';
import { log } from '../utils/logger.js';
import { PdfDocument, pdfPage } from '../utils/pdf.js';

function unavailable(message) {
    return new ApiError(409, message, [{ field: 'invoice', message, code: 'invoice_unavailable' }]);
}

async function invoiceSettings() {
    const settings = await StoreSettings.findById('store').select('businessDisplayName supportEmail invoice').lean();
    const invoice = settings?.invoice ?? {};
    const stateCode = invoice.stateCode ?? invoice.gstin?.slice(0, 2) ?? null;
    return {
        seller: {
            name: invoice.legalName ?? settings?.businessDisplayName ?? 'Manly Motorrad', gstin: invoice.gstin ?? null,
            addressLines: invoice.addressLines ?? [], stateCode, stateName: stateCode ? gstStates[stateCode] ?? null : null,
            email: invoice.email ?? settings?.supportEmail ?? null, phone: invoice.phone ?? null
        },
        hsnCode: invoice.hsnCode ?? null, shippingSac: invoice.shippingSac ?? null,
        gstRatePercent: invoice.gstRatePercent ?? null, prefix: invoice.prefix ?? 'MM', terms: invoice.terms ?? null
    };
}

function buyerFrom(address, email) {
    const stateCode = gstStateCode(address?.stateOrUnionTerritory);
    const lines = [address?.addressLine1, address?.addressLine2, address?.landmark, address?.locality,
        [address?.cityOrDistrict, address?.stateOrUnionTerritory, address?.pincode].filter(Boolean).join(', ')]
        .filter(value => typeof value === 'string' && value.trim());
    return {
        name: address?.recipientName ?? null, gstin: null, addressLines: lines, stateCode,
        stateName: stateCode ? gstStates[stateCode] : address?.stateOrUnionTerritory ?? null,
        email: email ?? null, phone: address?.phone ?? null
    };
}

function taxedLine(line, rate, intraState) {
    const tax = taxBreakdown(line.amountPaise, rate, intraState);
    return { ...line, gstRatePercent: rate, ...tax };
}

function totalsOf(lines) {
    const sum = key => lines.reduce((total, line) => total + line[key], 0);
    return {
        discountPaise: sum('discountPaise'), taxablePaise: sum('taxablePaise'), cgstPaise: sum('cgstPaise'),
        sgstPaise: sum('sgstPaise'), igstPaise: sum('igstPaise'), totalPaise: sum('amountPaise')
    };
}

async function orderLines(order, settings) {
    const products = await Product.find({ _id: { $in: order.items.map(item => item.product) } }).select('sku').lean();
    const skus = new Map(products.map(product => [String(product._id), product.sku ?? null]));
    const gross = order.items.map(item => item.unitPricePaise * item.quantity);
    const discounts = allocate(order.discountPaise ?? 0, gross);
    const lines = order.items.map((item, index) => ({
        description: item.name, sku: skus.get(String(item.product)) ?? null, hsnCode: settings.hsnCode,
        quantity: item.quantity, unitPricePaise: item.unitPricePaise, discountPaise: discounts[index],
        amountPaise: gross[index] - discounts[index]
    }));
    if (order.shippingPaise > 0) {
        lines.push({
            description: 'Shipping and handling', sku: null, hsnCode: settings.shippingSac, quantity: 1,
            unitPricePaise: order.shippingPaise, discountPaise: 0, amountPaise: order.shippingPaise
        });
    }
    return lines;
}

function customOrderLines(order, settings) {
    const finish = order.finish.replace(/_/g, ' ');
    return [{
        description: `Custom ${order.part} for ${order.bike.modelName} ${order.bike.year} (${finish}), shipping included`,
        sku: null, hsnCode: settings.hsnCode, quantity: 1, unitPricePaise: order.pricePaise, discountPaise: 0, amountPaise: order.pricePaise
    }];
}

async function loadSource(sourceType, id, userId) {
    const owned = userId ? { user: userId } : {};
    if (sourceType === 'order') {
        const order = await Order.findOne({ ...checkoutOrderFilter, _id: id, ...owned }).lean();
        if (!order) throw new ApiError(404, 'Order not found');
        if (order.status !== 'paid') throw unavailable('An invoice is issued once the order is paid');
        return order;
    }
    const order = await CustomOrder.findOne({ _id: id, ...owned }).lean();
    if (!order) throw new ApiError(404, 'Custom order not found');
    if (order.status === 'canceled' || !['advance', 'balance'].every(stage => settledStageStates.includes(order.payments[stage].state))) {
        throw unavailable('An invoice is issued once the custom order is fully paid');
    }
    return order;
}

let collectionsReady;
function ensureCollections() {
    collectionsReady ??= Promise.all([Invoice.createCollection(), Counter.createCollection(), Invoice.init()])
        .catch(error => {
            collectionsReady = undefined;
            throw error;
        });
    return collectionsReady;
}

// Returns the invoice for a paid order or fully paid custom order, issuing it
// on first request. The number and the invoice commit together, so numbers
// have no gaps; a concurrent issue for the same source returns the winner.
export async function invoiceFor(sourceType, id, userId = null) {
    const existing = await Invoice.findOne({ sourceType, source: id, ...(userId && { user: userId }) }).lean();
    if (existing) return existing;
    const source = await loadSource(sourceType, id, userId);
    const settings = await invoiceSettings();
    const customer = await User.findById(source.user).select('email').lean();
    const buyer = buyerFrom(source.deliveryAddress, customer?.email);
    const intraState = Boolean(settings.seller.stateCode && buyer.stateCode === settings.seller.stateCode);
    const raw = sourceType === 'order' ? await orderLines(source, settings) : customOrderLines(source, settings);
    const lines = raw.map(line => taxedLine(line, settings.gstRatePercent, intraState));
    const issuedAt = new Date();
    const year = financialYear(issuedAt);
    await ensureCollections();
    try {
        const invoice = await mongoose.connection.transaction(async session => {
            const counter = await Counter.findOneAndUpdate({ _id: `invoice:${year}` }, { $inc: { seq: 1 } },
                { upsert: true, new: true, session }).lean();
            const [created] = await Invoice.create([{
                number: `${settings.prefix}/${year}/${String(counter.seq).padStart(6, '0')}`, financialYear: year,
                sequence: counter.seq, sourceType, source: source._id, user: source.user, issuedAt,
                seller: settings.seller, buyer, placeOfSupply: buyer.stateCode, intraState, lines,
                couponCode: source.coupon?.code ?? null, totals: totalsOf(lines), terms: settings.terms
            }], { session });
            return created.toObject();
        });
        log('info', 'invoice.issued', { sourceType, intraState, taxed: settings.gstRatePercent !== null });
        return invoice;
    } catch (error) {
        if (error.code !== 11000) throw error;
        const winner = await Invoice.findOne({ sourceType, source: id }).lean();
        if (!winner) throw error;
        return winner;
    }
}

const iso = date => date?.toISOString() ?? null;
const party = value => ({
    name: value.name ?? null, gstin: value.gstin ?? null, addressLines: value.addressLines ?? [],
    stateCode: value.stateCode ?? null, stateName: value.stateName ?? null, email: value.email ?? null, phone: value.phone ?? null
});

export function invoiceView(invoice) {
    return {
        id: String(invoice._id), number: invoice.number, financialYear: invoice.financialYear,
        sourceType: invoice.sourceType, sourceId: String(invoice.source), issuedAt: iso(invoice.issuedAt),
        currency: 'INR', pricesIncludeTax: true, seller: party(invoice.seller), buyer: party(invoice.buyer),
        placeOfSupply: invoice.placeOfSupply ?? null, intraState: invoice.intraState, couponCode: invoice.couponCode ?? null,
        lines: invoice.lines.map(line => ({
            description: line.description, sku: line.sku ?? null, hsnCode: line.hsnCode ?? null, quantity: line.quantity,
            unitPricePaise: line.unitPricePaise, discountPaise: line.discountPaise, amountPaise: line.amountPaise,
            taxablePaise: line.taxablePaise, gstRatePercent: line.gstRatePercent ?? null,
            cgstPaise: line.cgstPaise, sgstPaise: line.sgstPaise, igstPaise: line.igstPaise
        })),
        totals: { ...invoice.totals }, terms: invoice.terms ?? null
    };
}

export async function listInvoices({ from, to, cursor, limit }) {
    const conditions = [];
    if (from) conditions.push({ issuedAt: { $gte: from } });
    if (to) conditions.push({ issuedAt: { $lt: to } });
    if (cursor) conditions.push({ $or: cursorFilter(cursor) });
    const rows = await Invoice.find(conditions.length ? { $and: conditions } : {}).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return {
        invoices: page.map(invoice => ({
            id: String(invoice._id), number: invoice.number, sourceType: invoice.sourceType, sourceId: String(invoice.source),
            issuedAt: iso(invoice.issuedAt), buyerName: invoice.buyer?.name ?? null, totals: { ...invoice.totals }
        })),
        nextCursor
    };
}

const rupees = paise => `Rs. ${formatRupees(paise)}`;
const istDate = date => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }).format(date);
export const orderReference = id => String(id).slice(-8).toUpperCase();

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
