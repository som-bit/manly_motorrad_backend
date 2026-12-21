import mongoose from 'mongoose';
import { Enquiry, maxOwnerNotes, maxQuotes, openEnquiryStatuses } from '../../models/enquiry.model.js';
import { EnquiryPhoto } from '../../models/enquiry-photo.model.js';
import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { cursorFilter, cursorPage, newestFirst } from '../../utils/cursor-page.js';
import { errorKind, log } from '../../utils/logger.js';
import { ensureCustomOrder } from './custom-orders.js';
import { enquiryConflict, expireQuotes, quoteConflict } from './enquiry-quotes.js';
import { enquiryLifecycle } from './enquiry.state.js';
import { setWhatsappOptIn } from '../accounts/whatsapp-consent.service.js';
import { queueNotifications, shortRef } from '../notifications/notification.service.js';

export { enquiryFinishes, enquiryStatuses, maxEnquiryPhotos, quoteLimits } from '../../models/enquiry.model.js';

// values: validated enquiry fields; photos: [{ bytes, mime }], already decoded;
// whatsappOptIn: the customer's consent, saved with the enquiry (undefined: unchanged).
// Photos are stored first; if the enquiry then fails, they are removed.
export async function createEnquiry(userId, values, photos, { whatsappOptIn } = {}) {
    const _id = new mongoose.Types.ObjectId();
    const documents = photos.map(photo => ({ _id: new mongoose.Types.ObjectId(), enquiry: _id, user: userId, ...photo }));
    if (documents.length) await EnquiryPhoto.insertMany(documents);
    let enquiry;
    try {
        enquiry = await mongoose.connection.transaction(async session => {
            const [created] = await Enquiry.create([{ _id, user: userId, ...values, photoIds: documents.map(photo => photo._id) }], { session });
            if (whatsappOptIn !== undefined) await setWhatsappOptIn(userId, whatsappOptIn, session);
            await queueNotifications('enquiry.submitted', { sourceId: _id, user: userId, data: { enquiryRef: shortRef(_id), linkId: String(_id) } }, session);
            return created;
        });
    } catch (error) {
        if (documents.length) await EnquiryPhoto.deleteMany({ enquiry: _id }).catch(cleanup =>
            log('warn', 'enquiry.photo_cleanup_failed', { kind: errorKind(cleanup) }));
        throw error;
    }
    log('info', 'enquiry.created', { photoCount: documents.length, finish: values.finish });
    return enquiry.toObject();
}

export async function customerEnquiryById(userId, id) {
    await expireQuotes({ _id: id, user: userId });
    const enquiry = await Enquiry.findOne({ _id: id, user: userId }).lean();
    if (!enquiry) throw new ApiError(404, 'Enquiry not found');
    return enquiry;
}

export async function listEnquiriesForCustomer(userId, { cursor, limit }) {
    const filter = { user: userId };
    if (cursor !== undefined) filter.$or = cursorFilter(cursor);
    await expireQuotes({ user: userId });
    const rows = await Enquiry.find(filter).sort(newestFirst).limit(limit + 1).lean();
    return cursorPage(rows, limit);
}

// One stored photo of an enquiry matching enquiryFilter ({ _id } for the
// owner, plus user for the customer): { bytes, mime }, or 404.
export async function enquiryPhoto(enquiryFilter, photoId) {
    const enquiry = await Enquiry.findOne({ ...enquiryFilter, photoIds: photoId }).select('_id').lean();
    const photo = enquiry && await EnquiryPhoto.findOne({ _id: photoId, enquiry: enquiry._id });
    if (!photo) throw new ApiError(404, 'Photo not found');
    return photo;
}

// Withdrawing twice answers with the withdrawn enquiry.
export async function withdrawEnquiry(userId, id) {
    const filter = { _id: id, user: userId };
    await expireQuotes(filter);
    const saved = await enquiryLifecycle.transition(filter, 'withdrawn', { anyFrom: true, match: { user: userId } });
    if (saved) {
        log('info', 'enquiry.withdrawn');
        return saved;
    }
    const current = await customerEnquiryById(userId, id);
    if (current.status === 'withdrawn') return current;
    const message = 'This enquiry can no longer be withdrawn';
    throw new ApiError(409, message, [{ field: 'enquiry', message, code: 'enquiry_not_open' }]);
}

// Records the customer's decision on a live quote. The quote must still be
// the enquiry's open quote and within its validity when the write lands.
// alreadyDone(quote) says whether a repeat of an applied decision matches.
async function decideQuote(userId, id, quoteId, decision, fields, alreadyDone) {
    const now = new Date();
    await expireQuotes({ _id: id, user: userId }, now);
    const saved = await mongoose.connection.transaction(async session => {
        const result = await enquiryLifecycle.transition({ _id: id }, decision, {
            anyFrom: true, decidedAt: now, quoteFields: fields, session,
            match: { user: userId, quotes: { $elemMatch: { _id: quoteId, status: 'sent', validUntil: { $gt: now } } } }
        });
        if (result) {
            await queueNotifications(`quote.${decision === 'accepted' ? 'accepted' : 'declined'}`, {
                sourceId: quoteId, user: userId,
                data: {
                    enquiryRef: shortRef(id), linkId: String(id),
                    advancePaise: result.quotes.find(entry => String(entry._id) === quoteId)?.advancePaise
                }
            }, session);
        }
        return result;
    });
    if (saved) {
        log('info', `enquiry.quote_${decision}`);
        return saved;
    }
    const current = await customerEnquiryById(userId, id);
    const quote = current.quotes?.find(entry => String(entry._id) === quoteId);
    if (!quote) throw new ApiError(404, 'Quote not found');
    if (quote.status === decision && alreadyDone(quote)) return current;
    throw quoteConflict(current, quote);
}

// Accepting delivers to one of the customer's saved addresses and opens
// the custom order (once). Returns { enquiry, order }.
export async function acceptQuote(userId, id, quoteId, addressId) {
    const user = await User.findById(userId).select('+savedAddresses').lean();
    const delivery = user?.savedAddresses?.find(entry => String(entry._id) === addressId);
    if (!delivery) throw new ApiError(404, 'Address not found');
    const enquiry = await decideQuote(userId, id, quoteId, 'accepted', { addressId }, quote => String(quote.addressId) === addressId);
    return { enquiry, order: await ensureCustomOrder(enquiry, delivery) };
}

export function declineQuote(userId, id, quoteId, declineReason) {
    return decideQuote(userId, id, quoteId, 'declined', { declineReason }, () => true);
}

// Owner reads carry the customer's name (and contact details in detail).
const withCustomer = (query, detail) => query.populate('user', detail ? 'fullname email phone' : 'fullname').lean();

async function requireEnquiry(id) {
    const enquiry = await withCustomer(Enquiry.findById(id), true);
    if (!enquiry) throw new ApiError(404, 'Enquiry not found');
    return enquiry;
}

export async function listEnquiriesForOwner({ status, cursor, limit }) {
    const filter = {};
    if (status !== undefined) filter.status = status;
    if (cursor !== undefined) filter.$or = cursorFilter(cursor);
    await expireQuotes({});
    const rows = await withCustomer(Enquiry.find(filter).sort(newestFirst).limit(limit + 1), false);
    return cursorPage(rows, limit);
}

export async function enquiryForOwner(id) {
    await expireQuotes({ _id: id });
    return requireEnquiry(id);
}

export async function addOwnerNote(id, note) {
    const saved = await withCustomer(Enquiry.findOneAndUpdate(
        { _id: id, [`ownerNotes.${maxOwnerNotes - 1}`]: { $exists: false } },
        { $push: { ownerNotes: { text: note, createdAt: new Date() } } },
        { returnDocument: 'after', runValidators: true }), true);
    if (!saved) {
        await requireEnquiry(id);
        throw enquiryConflict('notes_full', `An enquiry holds at most ${maxOwnerNotes} notes`);
    }
    log('debug', 'owner.enquiry_note_added', { noteCount: saved.ownerNotes.length });
    return saved;
}

// Closing twice answers with the closed enquiry.
export async function closeEnquiry(id, reason) {
    await expireQuotes({ _id: id });
    const saved = await enquiryLifecycle.transition({ _id: id }, 'closed', {
        anyFrom: true, closedReason: reason, read: query => withCustomer(query, true)
    });
    if (saved) {
        log('debug', 'owner.enquiry_closed');
        return saved;
    }
    const current = await requireEnquiry(id);
    if (current.status === 'closed') return current;
    throw enquiryConflict('enquiry_not_open', 'This enquiry can no longer be closed');
}

function queueQuoteSent(enquiry, session) {
    const sent = enquiry.quotes.at(-1);
    return queueNotifications('quote.sent', {
        sourceId: sent._id, user: enquiry.user,
        data: {
            enquiryRef: shortRef(enquiry._id), linkId: String(enquiry._id), pricePaise: sent.pricePaise, advancePaise: sent.advancePaise, balancePaise: sent.balancePaise,
            leadMinDays: sent.leadTime.minDays, leadMaxDays: sent.leadTime.maxDays, validUntil: sent.validUntil.toISOString()
        }
    }, session);
}

// Sends a new quote; a still-open earlier quote is superseded. Allowed until
// the enquiry is accepted, withdrawn or closed. quote: validated, status sent.
export async function sendQuote(id, quote, now) {
    await expireQuotes({ _id: id }, now);
    const current = await Enquiry.findById(id).select('status quotes').lean();
    if (!current) throw new ApiError(404, 'Enquiry not found');
    if (!openEnquiryStatuses.includes(current.status)) throw enquiryConflict('enquiry_not_open', 'This enquiry can no longer be quoted');
    if (current.quotes.length >= maxQuotes) throw enquiryConflict('quotes_full', `An enquiry holds at most ${maxQuotes} quotes`);
    const quotes = current.quotes.map(earlier => earlier.status === 'sent' ? { ...earlier, status: 'superseded' } : earlier);
    // Any concurrent decision, expiry or quote changes the status or the count.
    const saved = await mongoose.connection.transaction(async session => {
        const result = await enquiryLifecycle.transition(current, 'quoted', {
            match: { quotes: { $size: current.quotes.length } }, quotes: [...quotes, quote], session,
            read: query => withCustomer(query, true)
        });
        if (result) await queueQuoteSent(result, session);
        return result;
    });
    if (!saved) throw enquiryConflict('enquiry_changed', 'The enquiry changed; reload it and try again');
    return saved;
}
