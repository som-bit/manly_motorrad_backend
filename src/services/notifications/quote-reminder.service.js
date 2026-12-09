import mongoose from 'mongoose';
import { Enquiry } from '../../models/enquiry.model.js';
import { log } from '../../utils/logger.js';
import { queueNotifications, shortRef } from './notification.service.js';

const hourMs = 3_600_000;
export const reminderWindowMs = 48 * hourMs;
// A quote sent less than this long ago has just been announced; a reminder
// straight after "your quote is ready" would be noise, so very short
// validities get no reminder.
export const minQuoteAgeMs = 24 * hourMs;
const batchSize = 100;

// Queues one reminder (email and WhatsApp) for each live quote that expires
// within 48 hours. The quote is marked in the same transaction, so a quote is
// reminded once; the outbox key (event + quote id) backs that up.
async function remind(enquiry, quote, now) {
    return mongoose.connection.transaction(async session => {
        const marked = await Enquiry.updateOne({
            _id: enquiry._id, status: 'quoted',
            quotes: { $elemMatch: { _id: quote._id, status: 'sent', validUntil: { $gt: now }, reminderQueuedAt: null } }
        }, { $set: { 'quotes.$.reminderQueuedAt': now } }, { session });
        if (!marked.modifiedCount) return false;
        await queueNotifications('quote.reminder', {
            sourceId: quote._id, user: enquiry.user,
            data: { enquiryRef: shortRef(enquiry._id), linkId: String(enquiry._id), pricePaise: quote.pricePaise, validUntil: quote.validUntil.toISOString() }
        }, session);
        return true;
    });
}

export async function sendQuoteReminders(now = new Date()) {
    const horizon = new Date(now.getTime() + reminderWindowMs);
    const settled = new Date(now.getTime() - minQuoteAgeMs);
    const due = { status: 'sent', validUntil: { $gt: now, $lte: horizon }, createdAt: { $lte: settled }, reminderQueuedAt: null };
    const enquiries = await Enquiry.find({ status: 'quoted', quotes: { $elemMatch: due } })
        .select('user quotes').sort({ _id: 1 }).limit(batchSize).lean();
    let queued = 0;
    for (const enquiry of enquiries) {
        const quote = enquiry.quotes.find(entry => entry.status === 'sent' && entry.validUntil > now && entry.validUntil <= horizon &&
            entry.createdAt <= settled && !entry.reminderQueuedAt);
        if (quote && await remind(enquiry, quote, now)) queued++;
    }
    if (queued) log('info', 'notification.quote_reminders_queued', { count: queued });
    return queued;
}
