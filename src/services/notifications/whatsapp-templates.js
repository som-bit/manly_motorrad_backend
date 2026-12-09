import { config } from '../../config.js';

// The WhatsApp utility templates. Each body, its variables and its sample are
// what docs/whatsapp-templates.md registers with Meta: change one, change the
// other (tests/whatsapp.test.js checks they agree). A body never starts or ends
// with a variable. Every template has one URL button whose registered URL is
// the storefront origin plus "/{{1}}"; the variable carries the path.
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const money = paise => rupees.format((Number(paise) || 0) / 100);
const day = iso => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

const buildSteps = {
    'custom_order.in_production': () => 'production has started',
    'custom_order.quality_check': () => 'it is in quality check',
    'custom_order.ready_for_dispatch': () => 'it is ready for dispatch',
    'custom_order.shipped': d => (d.carrier ? `it has shipped with ${d.carrier}, tracking ${d.trackingNumber}` : 'it has shipped'),
    'custom_order.delivered': () => 'it has been delivered'
};
const requestSteps = {
    'after_sales.requested': 'we received your request', 'after_sales.approved': 'it was approved',
    'after_sales.rejected': 'we could not approve it', 'after_sales.completed': 'it is complete',
    'refund.failed': 'your refund did not go through and we are on it'
};
const ownerLabels = {
    'order.paid': 'New paid order', 'enquiry.submitted': 'New enquiry', 'quote.accepted': 'Quote accepted', 'quote.declined': 'Quote declined',
    'custom_order.advance_paid': 'Advance received', 'custom_order.balance_paid': 'Balance received',
    'after_sales.requested': 'New after-sales request', 'refund.failed': 'Refund failed', 'payment.reconciliation_needed': 'Payment needs a check'
};
const reference = d => d.orderRef ?? d.enquiryRef ?? d.requestRef ?? d.refundRef ?? '-';

export const whatsappTemplates = {
    order_confirmed: {
        body: 'Your Manly Motorrad order {{1}} is confirmed. We received your payment of {{2}}. Tap below to view your order.',
        variables: d => [d.orderRef, money(d.totalPaise)], sample: ['A1B2C3D4', '₹12,500.00'], button: 'View order',
        fields: ['Order reference', 'Amount paid']
    },
    order_shipped: {
        body: 'Your Manly Motorrad order {{1}} has shipped with {{2}}. Tracking number: {{3}}. Tap below to follow it.',
        variables: d => [d.orderRef, d.carrier ?? 'our courier', d.trackingNumber ?? '-'], sample: ['A1B2C3D4', 'Delhivery', 'DL123456789'], button: 'Track order',
        fields: ['Order reference', 'Courier', 'Tracking number']
    },
    order_delivered: {
        body: 'Your Manly Motorrad order {{1}} is marked delivered. Tap below to view it.',
        variables: d => [d.orderRef], sample: ['A1B2C3D4'], button: 'View order',
        fields: ['Order reference']
    },
    order_canceled: {
        body: 'Your Manly Motorrad order {{1}} has been canceled. Tap below for details.',
        variables: d => [reference(d)], sample: ['A1B2C3D4'], button: 'View details',
        fields: ['Order or request reference']
    },
    enquiry_received: {
        body: 'We received your Manly Motorrad enquiry {{1}}. We will review it and send a quote. Tap below to view it.',
        variables: d => [d.enquiryRef], sample: ['E5F6A7B8'], button: 'View enquiry',
        fields: ['Enquiry reference']
    },
    quote_ready: {
        body: 'Your Manly Motorrad quote for enquiry {{1}} is ready: {{2}} in total, valid until {{3}}. Tap below to review it.',
        variables: d => [d.enquiryRef, money(d.pricePaise), day(d.validUntil)], sample: ['E5F6A7B8', '₹24,000.00', '2026-12-31'], button: 'Review quote',
        fields: ['Enquiry reference', 'Quoted total', 'Quote valid until (YYYY-MM-DD)']
    },
    quote_reminder: {
        body: 'Your Manly Motorrad quote for enquiry {{1}} expires on {{2}}. Tap below to review it.',
        variables: d => [d.enquiryRef, day(d.validUntil)], sample: ['E5F6A7B8', '2026-12-31'], button: 'Review quote',
        fields: ['Enquiry reference', 'Quote valid until (YYYY-MM-DD)']
    },
    payment_request: {
        body: 'A payment of {{1}} is due for your Manly Motorrad build (ref {{2}}). Tap below to pay.',
        variables: d => [money(d.advancePaise ?? d.balanceDuePaise), reference(d)], sample: ['₹12,000.00', 'E5F6A7B8'], button: 'Pay now',
        fields: ['Amount due', 'Enquiry or build reference']
    },
    payment_received: {
        body: 'We received your payment of {{1}} for your Manly Motorrad build {{2}}. Tap below to view it.',
        variables: d => [money(d.amountPaise), d.orderRef], sample: ['₹12,000.00', 'C9D0E1F2'], button: 'View build',
        fields: ['Amount received', 'Build reference']
    },
    build_update: {
        body: 'Update on your Manly Motorrad build {{1}}: {{2}}. Tap below for details.',
        variables: d => [d.orderRef, buildSteps[d.step]?.(d) ?? 'there is an update'], sample: ['C9D0E1F2', 'production has started'], button: 'View build',
        fields: ['Build reference', 'Short status phrase, for example production has started']
    },
    request_update: {
        body: 'Update on your Manly Motorrad request {{1}}: {{2}}. Tap below for details.',
        variables: d => [reference(d), requestSteps[d.step] ?? 'there is an update'], sample: ['R3S4T5U6', 'it was approved'], button: 'View request',
        fields: ['Request or refund reference', 'Short status phrase, for example it was approved']
    },
    refund_processed: {
        body: 'Your Manly Motorrad refund {{1}} of {{2}} has been processed. Banks can take a few days to show it. Tap below to view your order.',
        variables: d => [d.refundRef, money(d.amountPaise)], sample: ['F7G8H9I0', '₹12,500.00'], button: 'View order',
        fields: ['Refund reference', 'Refund amount']
    },
    owner_alert: {
        body: 'Manly Motorrad alert: {{1}} ({{2}}). Tap below to open the admin.',
        variables: d => [ownerLabels[d.step] ?? 'Something needs a look', reference(d)], sample: ['New paid order', 'A1B2C3D4'], button: 'Open admin',
        fields: ['Alert label, for example New paid order', 'Reference']
    }
};

export const whatsappTemplateNames = Object.keys(whatsappTemplates);

// Which template carries an event to an audience; null when WhatsApp skips it.
// A few events share a template and the data picks: the ready-for-dispatch
// step asks for payment while a balance is owed, and an approved cancellation
// is a canceled order.
export function whatsappTemplateFor(event, audience, data) {
    if (audience === 'owner') return 'owner_alert';
    if (event === 'order.paid') return 'order_confirmed';
    if (['order.shipped', 'order.delivered'].includes(event)) return `order_${event.slice(6)}`;
    if (event === 'enquiry.submitted') return 'enquiry_received';
    if (event === 'quote.sent') return 'quote_ready';
    if (event === 'quote.reminder') return 'quote_reminder';
    if (event === 'quote.accepted') return 'payment_request';
    if (event === 'quote.declined') return null;
    if (event === 'custom_order.advance_paid' || event === 'custom_order.balance_paid') return 'payment_received';
    if (event === 'custom_order.canceled') return 'order_canceled';
    if (event === 'custom_order.ready_for_dispatch' && data.balanceDuePaise > 0) return 'payment_request';
    if (event.startsWith('custom_order.')) return 'build_update';
    if (event === 'after_sales.approved' && data.kind === 'cancellation') return 'order_canceled';
    if (event.startsWith('after_sales.') || event === 'refund.failed') return 'request_update';
    if (event === 'refund.processed') return 'refund_processed';
    return null;
}

// The storefront path a message links to, from the step (event) and its data.
function linkPath(d) {
    const id = d.linkId;
    if (!id) return 'orders';
    const step = d.step ?? '';
    if (step.startsWith('quote.') || step.startsWith('enquiry.')) return `enquiries/${id}`;
    if (step.startsWith('custom_order.')) return `custom-orders/${id}`;
    if (step.startsWith('refund.')) return d.sourceType === 'custom_order' ? `custom-orders/${id}` : `orders/${id}`;
    return `orders/${id}`;
}

const adminPath = d => (d.step === 'order.paid' || (d.step === 'payment.reconciliation_needed' && d.kind === 'order')
    ? `admin/orders/${d.linkId}` : 'admin');

const param = value => String(value ?? '-').replace(/\s+/g, ' ').trim().slice(0, 120) || '-';

// The Cloud API template message pieces and the plain text a person would read.
export function renderWhatsapp(template, data = {}) {
    const entry = whatsappTemplates[template];
    if (!entry) throw new Error(`Unknown WhatsApp template: ${template}`);
    const variables = entry.variables(data).map(param);
    const text = entry.body.replace(/\{\{(\d)\}\}/g, (match, index) => variables[Number(index) - 1]);
    const suffix = template === 'owner_alert' ? adminPath(data) : linkPath(data);
    return { name: template, language: 'en', variables, text, buttonSuffix: suffix, buttonUrl: `${config().storefrontOrigins[0] ?? ''}/${suffix}` };
}
