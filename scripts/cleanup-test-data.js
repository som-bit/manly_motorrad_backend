// Finds and removes test data from a staging database: test products (by exact slug),
// reviews, enquiries,
// after-sales requests (returns), orders, custom orders, refunds and invoices
// whose text fields contain the whole word "test", "Claude smoke" or "ZZTEST...",
// or whose courier / tracking is "Test courier" / TEST123456. Dependents of a
// matched record (photos, refunds, invoices) go with it. An enquiry and its
// custom order go together, whichever one matched.
//
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/cleanup-test-data.js           # dry run
//   MAINTENANCE_MONGODB_URI='...' MAINTENANCE_DB_NAME='...' node scripts/cleanup-test-data.js --apply   # deletes
//
// Dry run is the default and writes nothing. It prints the collection, id, the
// matching field and the reason, never the text itself. Never point it at the
// live database: matches are by word, so read the dry-run list first.
// Orders that still hold reserved stock (unpaid checkouts) are skipped and
// listed: deleting one would lose those units for good, so cancel it or wait for
// the expiry sweep and run again. Shelf stock is otherwise not adjusted (see the
// note printed at the end). Coupon use counts are recomputed for the coupons the
// deleted orders used, and the invoice counter is rewound only when the deleted
// invoices were the last numbers of their financial year.
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { AfterSalesPhoto } from '../src/models/after-sales-photo.model.js';
import { AfterSalesRequest } from '../src/models/after-sales-request.model.js';
import { Counter } from '../src/models/counter.model.js';
import { Coupon } from '../src/models/coupon.model.js';
import { CustomOrder } from '../src/models/custom-order.model.js';
import { EnquiryPhoto } from '../src/models/enquiry-photo.model.js';
import { Enquiry } from '../src/models/enquiry.model.js';
import { Invoice } from '../src/models/invoice.model.js';
import { Order } from '../src/models/orders.model.js';
import { Product } from '../src/models/product.models.js';
import { ProductImage } from '../src/models/product-image.model.js';
import { Refund } from '../src/models/refund.model.js';
import { Review } from '../src/models/reviews.models.js';
import { StockMovement } from '../src/models/stock-movement.model.js';

// Whole word "test" (so "contest" and "attest" do not match), "Claude smoke",
// or a ZZTEST marker; and the fixed fake tracking number.
const wordPattern = '(\\btest\\b|claude smoke|zztest)';
const trackingPattern = '^TEST123456$';
const word = field => ({ [field]: { $regex: wordPattern, $options: 'i' } });
const tracking = field => ({ [field]: { $regex: trackingPattern, $options: 'i' } });

// Fields checked per collection. A record matches when any one does.
const rules = [
    { label: 'review', model: Review, fields: ['comment'].map(word) },
    { label: 'enquiry', model: Enquiry, fields: ['notes', 'part', 'finishNote', 'closedReason', 'ownerNotes.text'].map(word) },
    { label: 'after_sales', model: AfterSalesRequest, fields: ['details', 'resolutionNote'].map(word) },
    { label: 'order', model: Order, fields: [...['fulfillment.carrier', 'deliveryAddress.recipientName'].map(word),
        ...['fulfillment.trackingNumber', 'trackingNumber'].map(tracking)] },
    { label: 'custom_order', model: CustomOrder, fields: [...['shipment.carrier', 'part', 'ownerNotes.text', 'deliveryAddress.recipientName'].map(word),
        ...['shipment.trackingNumber', 'trackingNumber'].map(tracking)] },
    { label: 'refund', model: Refund, fields: ['note', 'reference'].map(word) },
    { label: 'invoice', model: Invoice, fields: ['buyer.name', 'lines.description'].map(word) }
];

// Products made while testing. Exact slugs only: nothing else is ever treated as a test product.
export const testProductSlugs = ['2test', 'test', 'test25', 'test-product-delete-me'];

const fieldOf = condition => Object.keys(condition)[0];
const reasonOf = condition => condition[fieldOf(condition)].$regex === trackingPattern ? 'test tracking number' : 'test wording';

async function matched({ model, fields }) {
    const rows = [];
    for (const condition of fields) {
        const ids = await model.find(condition).select('_id').lean();
        for (const { _id } of ids) rows.push({ id: String(_id), field: fieldOf(condition), reason: reasonOf(condition) });
    }
    return rows;
}

const idsOf = rows => [...new Set(rows.map(row => row.id))];
const oid = id => new mongoose.Types.ObjectId(id);
const objectIds = ids => ids.map(oid);

// Builds the full delete plan: matched records plus everything that hangs off them.
export async function planCleanup() {
    const found = {};
    for (const rule of rules) found[rule.label] = await matched(rule);
    const ids = label => objectIds(idsOf(found[label]));

    // An order still reserving stock is left alone: nothing would give its units back.
    const matchedOrders = ids('order');
    const holding = await Order.find({ _id: { $in: matchedOrders }, reservationState: 'reserved' }).select('_id').lean();
    const heldIds = new Set(holding.map(row => String(row._id)));
    const orders = matchedOrders.filter(id => !heldIds.has(String(id)));

    // An enquiry and its custom order (one per enquiry) are deleted together.
    const toObjectIds = list => [...new Set(list.map(String))].map(oid);
    const enquiryOfCustomOrder = await CustomOrder.find({ _id: { $in: ids('custom_order') } }).select('enquiry').lean();
    const enquiries = toObjectIds([...ids('enquiry'), ...enquiryOfCustomOrder.map(row => row.enquiry)]);
    const customOrderOfEnquiry = await CustomOrder.find({ enquiry: { $in: enquiries } }).select('_id').lean();
    const customOrders = toObjectIds([...ids('custom_order'), ...customOrderOfEnquiry.map(row => row._id)]);
    const sources = [...orders, ...customOrders];

    const afterSalesOnOrders = await AfterSalesRequest.find({ order: { $in: orders } }).select('_id').lean();
    const afterSales = [...new Set([...ids('after_sales'), ...afterSalesOnOrders.map(row => row._id)].map(String))].map(oid);
    const refundRows = await Refund.find({ $or: [{ source: { $in: sources } }, { request: { $in: afterSales } }] }).select('_id').lean();
    const invoiceRows = await Invoice.find({ source: { $in: sources } }).select('_id').lean();

    // Test products by exact slug, unless an order that is staying refers to one.
    const testProducts = await Product.find({ slug: { $in: testProductSlugs } }).select('slug').lean();
    const stillOrdered = new Set((await Order.distinct('items.product', { _id: { $nin: orders }, 'items.product': { $in: testProducts.map(row => row._id) } })).map(String));
    const productRows = testProducts.map(row => ({ id: String(row._id), field: 'slug', reason: 'test product slug' }));
    const slugOf = new Map(testProducts.map(row => [String(row._id), row.slug]));
    found.product = productRows.filter(row => !stillOrdered.has(row.id)).map(row => ({ ...row, slug: slugOf.get(row.id) }));
    const products = found.product.map(row => oid(row.id));
    const productReviews = await Review.find({ product: { $in: products } }).select('_id').lean();
    const productImages = await ProductImage.find({ product: { $in: products } }).select('_id storage').lean();

    const plan = {
        review: [...new Set([...ids('review'), ...productReviews.map(row => row._id)].map(String))].map(oid),
        enquiry: enquiries,
        enquiryPhoto: (await EnquiryPhoto.find({ enquiry: { $in: enquiries } }).select('_id').lean()).map(row => row._id),
        afterSales,
        afterSalesPhoto: (await AfterSalesPhoto.find({ request: { $in: afterSales } }).select('_id').lean()).map(row => row._id),
        refund: [...new Set([...ids('refund'), ...refundRows.map(row => row._id)].map(String))].map(oid),
        invoice: [...new Set([...ids('invoice'), ...invoiceRows.map(row => row._id)].map(String))].map(oid),
        order: orders,
        customOrder: customOrders,
        product: products,
        productImage: productImages.map(row => row._id),
        productStockMovement: (await StockMovement.find({ product: { $in: products } }).select('_id').lean()).map(row => row._id)
    };
    const stockMovements = await StockMovement.countDocuments({ refType: 'order', refId: { $in: orders.map(String) } });
    const couponCodes = await Order.distinct('coupon.code', { _id: { $in: orders } });
    const orderedProducts = testProducts.filter(row => stillOrdered.has(String(row._id))).map(row => String(row._id));
    const objectStorePhotos = productImages.filter(row => row.storage?.provider === 'r2').length;
    return { found, plan, stockMovements, couponCodes, heldOrders: [...heldIds], orderedProducts, objectStorePhotos, productSlugs: Object.fromEntries(slugOf) };
}

// Invoice numbers have no gaps. The counter moves back only when what is left
// ends below every number that was deleted; otherwise it is left alone.
async function rewindInvoiceCounters(deletedInvoices, report) {
    const years = [...new Set(deletedInvoices.map(invoice => invoice.financialYear))];
    for (const year of years) {
        const [last] = await Invoice.find({ financialYear: year }).sort({ sequence: -1 }).limit(1).select('sequence').lean();
        const remaining = last?.sequence ?? 0;
        const lowestDeleted = Math.min(...deletedInvoices.filter(invoice => invoice.financialYear === year).map(invoice => invoice.sequence));
        if (remaining < lowestDeleted) {
            await Counter.updateOne({ _id: `invoice:${year}` }, { $set: { seq: remaining } });
            report(`invoice counter ${year} reset to ${remaining}`);
        } else {
            report(`invoice counter ${year} NOT reset: a real invoice has a higher number than a deleted one`);
        }
    }
}

export async function cleanupTestData({ apply = false, report = () => {} } = {}) {
    const { found, plan, stockMovements, couponCodes, heldOrders, orderedProducts, objectStorePhotos, productSlugs } = await planCleanup();
    for (const [label, rows] of Object.entries(found)) {
        for (const row of rows) report(`match  ${label}  ${row.id}${row.slug ? `  slug=${row.slug}` : ''}  field=${row.field}  reason=${row.reason}`);
    }
    const counts = Object.fromEntries(Object.entries(plan).map(([key, ids]) => [key, ids.length]));
    report(`${apply ? 'Deleting' : 'Would delete'}: ${JSON.stringify(counts)}`);
    for (const id of heldOrders) report(`skip   order  ${id}  still holds reserved stock; cancel it or wait for the expiry sweep, then run again`);
    for (const id of orderedProducts) report(`skip   product  ${id}  slug=${productSlugs[id]}  still referenced by an order that stays; delete or archive it in the owner dashboard instead`);
    if (objectStorePhotos) report(`note: ${objectStorePhotos} photo(s) of these products live in R2; their objects stay in the bucket (delete them in the Cloudflare dashboard)`);
    if (couponCodes.length) report(`note: coupon use counts will be recomputed for ${couponCodes.length} coupon(s): ${couponCodes.join(', ')}`);
    if (stockMovements) report(`note: ${stockMovements} stock movement(s) belong to these orders and are kept; correct shelf stock in the owner stock editor`);
    if (!apply) return { counts, applied: false, heldOrders, orderedProducts };

    const invoices = await Invoice.find({ _id: { $in: plan.invoice } }).select('financialYear sequence').lean();
    await Promise.all([
        EnquiryPhoto.deleteMany({ _id: { $in: plan.enquiryPhoto } }),
        AfterSalesPhoto.deleteMany({ _id: { $in: plan.afterSalesPhoto } }),
        Review.deleteMany({ _id: { $in: plan.review } }),
        Refund.deleteMany({ _id: { $in: plan.refund } }),
        Invoice.deleteMany({ _id: { $in: plan.invoice } })
    ]);
    await Promise.all([
        AfterSalesRequest.deleteMany({ _id: { $in: plan.afterSales } }),
        Enquiry.deleteMany({ _id: { $in: plan.enquiry } }),
        Order.deleteMany({ _id: { $in: plan.order } }),
        CustomOrder.deleteMany({ _id: { $in: plan.customOrder } })
    ]);
    await Promise.all([
        ProductImage.deleteMany({ _id: { $in: plan.productImage } }),
        StockMovement.deleteMany({ _id: { $in: plan.productStockMovement } })
    ]);
    await Product.deleteMany({ _id: { $in: plan.product } });
    for (const code of couponCodes) {
        const used = await Order.countDocuments({ 'coupon.code': code, status: { $ne: 'canceled' } });
        await Coupon.updateOne({ code }, { $set: { usedCount: used } });
    }
    await rewindInvoiceCounters(invoices, report);
    return { counts, applied: true, heldOrders, orderedProducts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const args = process.argv.slice(2);
        if (args.some(arg => arg !== '--apply')) throw new Error('Only --apply is accepted; omit it for a dry run');
        const { MAINTENANCE_MONGODB_URI: uri, MAINTENANCE_DB_NAME: dbName } = process.env;
        if (!uri || !dbName) throw new Error('Set MAINTENANCE_MONGODB_URI and MAINTENANCE_DB_NAME');
        const apply = args.includes('--apply');
        await mongoose.connect(uri, { dbName: dbName.trim() });
        await cleanupTestData({ apply, report: console.log });
        if (!apply) console.log('Dry run: nothing was deleted. Re-run with --apply to delete.');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}
