import mongoose from 'mongoose';
import { Counter } from '../../models/counter.model.js';
import { CustomOrder, settledStageStates } from '../../models/custom-order.model.js';
import { Invoice } from '../../models/invoice.model.js';
import { Order, checkoutOrderFilter } from '../../models/orders.model.js';
import { Product } from '../../models/product.models.js';
import { StoreSettings } from '../../models/store-settings.model.js';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { allocate, financialYear, gstStateCode, gstStates, taxBreakdown } from './gst.js';
import { log } from '../../utils/logger.js';

function unavailable(message) {
    return new ApiError(409, message, [{ field: 'invoice', message, code: 'invoice_unavailable' }]);
}

export async function invoiceSettings() {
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

export function buyerFrom(address, email) {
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
                { upsert: true, returnDocument: 'after', session }).lean();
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
