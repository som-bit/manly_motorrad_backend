import { Enquiry } from '../models/enquiry.model.js';
import { ApiError } from './api_error.js';
import { log } from './logger.js';

// Quotes expire lazily: every read or decision first marks the enquiry's
// overdue sent quote as expired. One update per call, scoped by filter.
export async function expireQuotes(filter, now = new Date()) {
    const result = await Enquiry.updateMany(
        { ...filter, status: 'quoted', quotes: { $elemMatch: { status: 'sent', validUntil: { $lte: now } } } },
        { $set: { status: 'expired', 'quotes.$.status': 'expired' } });
    if (result.modifiedCount) log('debug', 'enquiry.quotes_expired', { count: result.modifiedCount });
}

export function enquiryConflict(code, message) {
    log('debug', 'enquiry.conflict', { code });
    return new ApiError(409, message, [{ field: 'enquiry', message, code }]);
}

const quoteMessages = {
    superseded: ['quote_superseded', 'This quote was replaced by a newer one'],
    expired: ['quote_expired', 'This quote has expired'],
    declined: ['quote_declined', 'This quote was declined'],
    accepted: ['quote_accepted', 'This quote was already accepted']
};

// Why a decision on this quote cannot be made, as a 409.
export function quoteConflict(enquiry, quote) {
    if (['withdrawn', 'closed'].includes(enquiry.status)) {
        return enquiryConflict('enquiry_not_open', 'This enquiry is no longer open');
    }
    const [code, message] = quoteMessages[quote.status] ?? ['quote_not_open', 'This quote is no longer open'];
    return enquiryConflict(code, message);
}
