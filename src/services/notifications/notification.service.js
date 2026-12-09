import { Notification } from '../../models/notification.model.js';
import { whatsappTemplateFor } from './whatsapp-templates.js';

// What each event sends, to whom, and which data fields its templates may use.
// Data is whitelisted here: ids, amounts, carrier details and enums only. Free
// text (customer notes, reasons, owner notes) never enters the outbox.
const both = (customer, owner) => [['customer', customer], ['owner', owner]];
const customer = template => [['customer', template]];
const ownerOnly = template => [['owner', template]];
const customStep = (template, fields = []) => ({ fields: ['orderRef', ...fields], to: customer(template) });

export const notificationEvents = Object.freeze({
    'order.paid': { fields: ['orderRef', 'totalPaise'], to: both('order_paid', 'owner_order_paid') },
    'order.shipped': { fields: ['orderRef', 'carrier', 'trackingNumber'], to: customer('order_shipped') },
    'order.delivered': { fields: ['orderRef'], to: customer('order_delivered') },
    'enquiry.submitted': { fields: ['enquiryRef'], to: both('enquiry_received', 'owner_enquiry') },
    'quote.sent': {
        fields: ['enquiryRef', 'pricePaise', 'advancePaise', 'balancePaise', 'leadMinDays', 'leadMaxDays', 'validUntil'], to: customer('quote_sent')
    },
    'quote.reminder': { fields: ['enquiryRef', 'pricePaise', 'validUntil'], to: customer('quote_reminder') },
    'quote.accepted': { fields: ['enquiryRef', 'advancePaise'], to: both('quote_accepted', 'owner_quote_accepted') },
    'quote.declined': { fields: ['enquiryRef'], to: both('quote_declined', 'owner_quote_declined') },
    'custom_order.advance_paid': { fields: ['orderRef', 'amountPaise', 'stage'], to: both('advance_paid', 'owner_payment_received') },
    'custom_order.balance_paid': { fields: ['orderRef', 'amountPaise', 'stage'], to: both('balance_paid', 'owner_payment_received') },
    'custom_order.in_production': customStep('custom_in_production'),
    'custom_order.quality_check': customStep('custom_quality_check'),
    'custom_order.ready_for_dispatch': customStep('custom_ready_for_dispatch', ['balanceDuePaise']),
    'custom_order.shipped': customStep('custom_shipped', ['carrier', 'trackingNumber']),
    'custom_order.delivered': customStep('custom_delivered'),
    'custom_order.canceled': customStep('custom_canceled', ['refundDuePaise']),
    'after_sales.requested': { fields: ['requestRef', 'kind'], to: both('after_sales_requested', 'owner_after_sales_requested') },
    'after_sales.approved': { fields: ['requestRef', 'kind'], to: customer('after_sales_approved') },
    'after_sales.rejected': { fields: ['requestRef', 'kind'], to: customer('after_sales_rejected') },
    'after_sales.completed': { fields: ['requestRef', 'kind'], to: customer('after_sales_completed') },
    'refund.processed': { fields: ['refundRef', 'amountPaise', 'sourceType'], to: customer('refund_processed') },
    'refund.failed': { fields: ['refundRef', 'amountPaise', 'sourceType'], to: both('refund_failed', 'owner_refund_failed') },
    'payment.reconciliation_needed': { fields: ['orderRef', 'kind'], to: ownerOnly('owner_payment_check') }
});

// A short, readable reference for an id in an email subject.
export const shortRef = id => String(id).slice(-8).toUpperCase();

const maxText = 120;
function whitelisted(data, fields) {
    const clean = {};
    for (const field of fields) {
        const value = data[field];
        if (typeof value === 'number' && Number.isFinite(value)) clean[field] = value;
        else if (typeof value === 'string' && value && value.length <= maxText) clean[field] = value;
    }
    return clean;
}

const idOf = value => String(value?._id ?? value);

// Queues the event's emails inside the caller's transaction. sourceId names what
// changed (an order, a quote, a refund) and, with the event, the channel and the
// recipient, forms the idempotency key: a replayed or retried change queues each
// message once. user is the customer's id; an event with a customer message
// needs it. Pass the session of the transaction that writes the change.
export async function queueNotifications(event, { sourceId, user, data = {} }, session) {
    const entry = notificationEvents[event];
    if (!entry) throw new Error(`Unknown notification event: ${event}`);
    const clean = whitelisted(data, [...entry.fields, 'linkId']);
    for (const [audience, template] of entry.to) {
        if (audience === 'customer' && !user) continue;
        const recipient = audience === 'owner' ? { kind: 'owner' } : { kind: 'customer', user: idOf(user) };
        const who = audience === 'owner' ? 'owner' : `customer:${recipient.user}`;
        const queue = (channel, name, rowData) => Notification.updateOne(
            { idempotencyKey: `${event}:${idOf(sourceId)}:${channel}:${who}` },
            { $setOnInsert: { event, channel, recipient, template: name, data: rowData } },
            { upsert: true, session }
        );
        await queue('email', template, clean);
        // WhatsApp rows are queued for everyone; consent and the number are
        // checked when the message is sent, so a STOP in between still stops it.
        const whatsapp = whatsappTemplateFor(event, audience, clean);
        if (whatsapp) await queue('whatsapp', whatsapp, { ...clean, step: event });
    }
}
