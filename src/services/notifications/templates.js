import { config } from '../../config.js';

// Short, plain emails in the Manly Motorrad voice. Each template is a subject,
// a few lines and one link into the storefront. Data holds only whitelisted
// ids, amounts and carrier details; all of it is escaped before it is shown.
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const money = paise => rupees.format((Number(paise) || 0) / 100);
const day = iso => (iso ? new Date(iso).toISOString().slice(0, 10) : '');
const shipment = ({ carrier, trackingNumber }) => (carrier ? `Carrier: ${carrier}. Tracking number: ${trackingNumber}.` : '');
const kindLabel = { cancellation: 'cancellation', return: 'return', exchange: 'exchange', warranty: 'warranty' };
const label = ({ kind }) => kindLabel[kind] ?? 'after-sales';

// Storefront routes. linkId is the record's id; without one a link falls back to the home page.
const withId = base => d => (d.linkId ? `${base}/${d.linkId}` : '/');
const account = { orders: withId('/orders'), enquiries: withId('/enquiries'), custom: withId('/custom-orders') };
const adminHome = () => '/admin';
const adminOrder = withId('/admin/orders');
const owner = { orders: adminOrder, enquiries: adminHome, custom: adminHome, afterSales: adminHome, refunds: adminHome };
const refundLink = d => (d.sourceType === 'custom_order' ? account.custom(d) : account.orders(d));
const checkLink = d => (d.kind === 'order' ? adminOrder(d) : adminHome());

const customOrderStep = (subject, line, link = account.custom) => ({
    subject: d => `${subject} (${d.orderRef})`, lines: d => [line(d), shipment(d)], link, cta: 'View your build'
});

export const templates = {
    order_paid: { subject: d => `Order ${d.orderRef} confirmed`, lines: d => [`Payment of ${money(d.totalPaise)} received. We're getting your order ready.`], link: account.orders, cta: 'View order' },
    order_shipped: { subject: d => `Order ${d.orderRef} is on its way`, lines: d => ['Your order has left the workshop.', shipment(d)], link: account.orders, cta: 'Track order' },
    order_delivered: { subject: d => `Order ${d.orderRef} delivered`, lines: () => ['Your order is marked delivered. Ride safe, and tell us how it fits.'], link: account.orders, cta: 'View order' },
    enquiry_received: { subject: d => `We have your enquiry (${d.enquiryRef})`, lines: () => ["Thanks for the details. We'll study your bike and the part, then send a quote."], link: account.enquiries, cta: 'View enquiry' },
    quote_sent: {
        subject: d => `Your quote is ready (${d.enquiryRef})`,
        lines: d => [`Total ${money(d.pricePaise)}: ${money(d.advancePaise)} advance, ${money(d.balancePaise)} before dispatch.`,
            `Lead time ${d.leadMinDays}-${d.leadMaxDays} days. Valid until ${day(d.validUntil)}.`],
        link: account.enquiries, cta: 'Review quote'
    },
    quote_accepted: { subject: d => `Quote accepted (${d.enquiryRef})`, lines: () => ['Quote accepted. Pay the advance and we start your build.'], link: account.enquiries, cta: 'Pay advance' },
    quote_reminder: {
        subject: d => `Your quote expires soon (${d.enquiryRef})`,
        lines: d => [`Your quote of ${money(d.pricePaise)} is valid until ${day(d.validUntil)}.`, 'After that we would need to quote again.'],
        link: account.enquiries, cta: 'Review quote'
    },
    quote_declined: { subject: d => `Quote declined (${d.enquiryRef})`, lines: () => ['We have noted that you passed on this quote. Reach out any time and we will rework it.'], link: account.enquiries, cta: 'View enquiry' },
    advance_paid: { subject: d => `Advance received (${d.orderRef})`, lines: d => [`We received ${money(d.amountPaise)}. Your build is in the queue.`], link: account.custom, cta: 'View your build' },
    balance_paid: { subject: d => `Balance received (${d.orderRef})`, lines: d => [`We received ${money(d.amountPaise)}. Your part is cleared for dispatch.`], link: account.custom, cta: 'View your build' },
    custom_in_production: customOrderStep('In production', () => 'Your carbon is on the bench. Production has started.'),
    custom_quality_check: customOrderStep('Quality check', () => 'Layup is done. We are inspecting every edge and weave.'),
    custom_ready_for_dispatch: customOrderStep('Ready for dispatch', () => 'Your part passed inspection. Pay any balance and we will ship it.'),
    custom_shipped: customOrderStep('Shipped', () => 'Your part is on its way.'),
    custom_delivered: customOrderStep('Delivered', () => 'Your part is delivered. Fit it, ride it.'),
    custom_canceled: customOrderStep('Order canceled', d => (d.refundDuePaise > 0 ? `This order was canceled. ${money(d.refundDuePaise)} is due back to you.` : 'This order was canceled.')),
    after_sales_requested: { subject: d => `We have your ${label(d)} request (${d.requestRef})`, lines: () => ["We'll review it and get back to you soon."], link: account.orders, cta: 'View request' },
    after_sales_approved: { subject: d => `Your ${label(d)} request is approved (${d.requestRef})`, lines: () => ['Approved. Open your request for the next steps.'], link: account.orders, cta: 'View request' },
    after_sales_rejected: { subject: d => `Update on your ${label(d)} request (${d.requestRef})`, lines: () => ["We couldn't approve this request. Open it for the details."], link: account.orders, cta: 'View request' },
    after_sales_completed: { subject: d => `Your ${label(d)} request is complete (${d.requestRef})`, lines: () => ['All done on our side.'], link: account.orders, cta: 'View request' },
    refund_processed: { subject: d => `Refund processed (${d.refundRef})`, lines: d => [`${money(d.amountPaise)} has been refunded. Banks can take a few days to show it.`], link: refundLink, cta: 'View your order' },
    refund_failed: { subject: d => `Refund needs attention (${d.refundRef})`, lines: d => [`Your refund of ${money(d.amountPaise)} did not go through. We are on it and will be in touch.`], link: refundLink, cta: 'View your order' },
    owner_order_paid: { subject: d => `New paid order ${d.orderRef}`, lines: d => [`${money(d.totalPaise)} paid.`], link: owner.orders, cta: 'Open orders' },
    owner_enquiry: { subject: d => `New enquiry ${d.enquiryRef}`, lines: () => ['A customer sent a custom enquiry.'], link: owner.enquiries, cta: 'Open enquiries' },
    owner_quote_accepted: { subject: d => `Quote accepted (${d.enquiryRef})`, lines: () => ['A customer accepted a quote. A custom order is open.'], link: owner.custom, cta: 'Open custom orders' },
    owner_quote_declined: { subject: d => `Quote declined (${d.enquiryRef})`, lines: () => ['A customer declined a quote.'], link: owner.enquiries, cta: 'Open enquiries' },
    owner_payment_received: { subject: d => `${d.stage === 'advance' ? 'Advance' : 'Balance'} received (${d.orderRef})`, lines: d => [`${money(d.amountPaise)} received.`], link: owner.custom, cta: 'Open custom orders' },
    owner_after_sales_requested: { subject: d => `New ${label(d)} request (${d.requestRef})`, lines: () => ['A customer opened an after-sales request.'], link: owner.afterSales, cta: 'Open requests' },
    owner_refund_failed: { subject: d => `Refund failed (${d.refundRef})`, lines: d => [`A refund of ${money(d.amountPaise)} failed.`], link: owner.refunds, cta: 'Open refunds' },
    owner_payment_check: { subject: d => `Payment needs a check (${d.orderRef})`, lines: d => [`A payment on ${d.kind === 'custom_order' ? 'a custom order' : 'an order'} needs a person to look at it.`], link: checkLink, cta: 'Open in admin' }
};

export const templateKeys = Object.keys(templates);

const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

// Returns { subject, html, text } for a template key and its data.
export function renderEmail(template, data = {}, { name } = {}) {
    const entry = templates[template];
    if (!entry) throw new Error(`Unknown notification template: ${template}`);
    const origin = config().storefrontOrigins[0] ?? '';
    const url = `${origin}${entry.link(data)}`;
    const greeting = name ? `Hi ${name},` : 'Hi,';
    const lines = entry.lines(data).filter(Boolean);
    const subject = entry.subject(data);
    const text = [greeting, '', ...lines, '', `${entry.cta}: ${url}`, '', 'Manly Motorrad'].join('\n');
    const paragraphs = lines.map(line => `<p style="margin:0 0 12px">${escapeHtml(line)}</p>`).join('');
    const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:520px;margin:0 auto;padding:24px">`
        + `<h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(subject)}</h1><p style="margin:0 0 12px">${escapeHtml(greeting)}</p>${paragraphs}`
        + `<p style="margin:20px 0"><a href="${escapeHtml(url)}" style="background:#111;color:#fff;padding:10px 16px;text-decoration:none">${escapeHtml(entry.cta)}</a></p>`
        + `<p style="color:#666;margin:0">Manly Motorrad</p></body></html>`;
    return { subject, html, text };
}
