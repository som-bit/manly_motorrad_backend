import { Enquiry, enquiryStatuses, maxOwnerNotes, maxQuotes, openEnquiryStatuses, quoteLimits } from '../models/enquiry.model.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { cursorFilter, cursorPage, newestFirst, pageLimit } from '../utils/cursor-page.js';
import { ownerEnquiry, ownerEnquirySummary } from '../utils/enquiry-projections.js';
import { enquiryConflict, expireQuotes } from '../utils/enquiry-quotes.js';
import { log } from '../utils/logger.js';
import { body, invalid, parseTimestamp, text } from '../utils/request-validation.js';
import { sendEnquiryPhoto } from './user_controllers/customer-enquiries.controller.js';

const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));

function enquiryId(req) {
    if (!/^[a-f0-9]{24}$/i.test(req.params.enquiryId)) invalid('enquiryId', 'Must be an enquiry ID');
    return req.params.enquiryId;
}

const withCustomer = (query, detail) => query.populate('user', detail ? 'fullname email phone' : 'fullname').lean();

async function requireEnquiry(id) {
    const enquiry = await withCustomer(Enquiry.findById(id), true);
    if (!enquiry) throw new ApiError(404, 'Enquiry not found');
    return enquiry;
}

const conflict = enquiryConflict;

export const listOwnerEnquiries = asyncHandler(async (req, res) => {
    for (const [key, value] of Object.entries(req.query)) {
        if (!['status', 'cursor', 'limit'].includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    const { status, cursor } = req.query;
    const filter = {};
    if (status !== undefined) {
        if (!enquiryStatuses.includes(status)) invalid('status', 'Invalid enquiry status');
        filter.status = status;
    }
    const limit = pageLimit(req.query.limit, 100, 30);
    if (cursor !== undefined) filter.$or = cursorFilter(cursor);
    await expireQuotes({});
    const rows = await withCustomer(Enquiry.find(filter).sort(newestFirst).limit(limit + 1), false);
    const { page, nextCursor } = cursorPage(rows, limit);
    log('debug', 'owner.enquiries_listed', { resultCount: page.length, filtered: status !== undefined });
    return respond(res, { enquiries: page.map(ownerEnquirySummary), nextCursor });
});

export const getOwnerEnquiry = asyncHandler(async (req, res) => {
    const id = enquiryId(req);
    await expireQuotes({ _id: id });
    return respond(res, { enquiry: ownerEnquiry(await requireEnquiry(id)) });
});

export const getOwnerEnquiryPhoto = asyncHandler(async (req, res) =>
    sendEnquiryPhoto(res, { _id: enquiryId(req) }, req.params.photoId));

export const addOwnerEnquiryNote = asyncHandler(async (req, res) => {
    const id = enquiryId(req);
    const note = text(body(req, ['text'], ['text']).text, 'text', 2000);
    const saved = await withCustomer(Enquiry.findOneAndUpdate(
        { _id: id, [`ownerNotes.${maxOwnerNotes - 1}`]: { $exists: false } },
        { $push: { ownerNotes: { text: note, createdAt: new Date() } } },
        { new: true, runValidators: true }), true);
    if (!saved) {
        await requireEnquiry(id);
        throw conflict('notes_full', `An enquiry holds at most ${maxOwnerNotes} notes`);
    }
    log('debug', 'owner.enquiry_note_added', { noteCount: saved.ownerNotes.length });
    return respond(res, { enquiry: ownerEnquiry(saved) }, 201);
});

export const closeOwnerEnquiry = asyncHandler(async (req, res) => {
    const id = enquiryId(req);
    const reason = text(body(req, ['reason'], ['reason']).reason, 'reason', 500);
    await expireQuotes({ _id: id });
    const saved = await withCustomer(Enquiry.findOneAndUpdate({ _id: id, status: { $in: openEnquiryStatuses } },
        { $set: { status: 'closed', closedReason: reason, 'quotes.$[live].status': 'canceled' } },
        { new: true, runValidators: true, arrayFilters: [{ 'live.status': 'sent' }] }), true);
    if (saved) {
        log('debug', 'owner.enquiry_closed');
        return respond(res, { enquiry: ownerEnquiry(saved) });
    }
    const current = await requireEnquiry(id);
    if (current.status === 'closed') return respond(res, { enquiry: ownerEnquiry(current) });
    throw conflict('enquiry_not_open', 'This enquiry can no longer be closed');
});

function wholePaise(value, field, min, max) {
    if (!Number.isSafeInteger(value) || value < min || value > max) invalid(field, `Must be whole paise from ${min} to ${max}`);
    return value;
}

function quoteInput(req, now) {
    const input = body(req, ['specs', 'pricePaise', 'advancePaise', 'leadTime', 'paymentTerms', 'validUntil'], ['specs', 'validUntil']);
    const { minPaymentPaise, minPricePaise, maxPricePaise, maxValidityDays } = quoteLimits;
    const specs = text(input.specs, 'specs', 4000);
    const pricePaise = wholePaise(input.pricePaise, 'pricePaise', minPricePaise, maxPricePaise);
    // Half the price by default, rounded up to whole paise.
    const advancePaise = input.advancePaise === undefined ? Math.ceil(pricePaise / 2)
        : wholePaise(input.advancePaise, 'advancePaise', minPaymentPaise, pricePaise);
    const balancePaise = pricePaise - advancePaise;
    if (balancePaise !== 0 && balancePaise < minPaymentPaise) {
        invalid('advancePaise', `Leave a balance of 0 or at least ${minPaymentPaise} paise`);
    }
    const lead = input.leadTime;
    if (!lead || typeof lead !== 'object' || Array.isArray(lead) || Object.keys(lead).some(key => !['minDays', 'maxDays'].includes(key))) {
        invalid('leadTime', 'Must be an object with minDays and maxDays');
    }
    for (const key of ['minDays', 'maxDays']) {
        if (!Number.isInteger(lead[key]) || lead[key] < 1 || lead[key] > 365) invalid(`leadTime.${key}`, 'Must be a whole number of days from 1 to 365');
    }
    if (lead.minDays > lead.maxDays) invalid('leadTime.maxDays', 'Must be at least minDays');
    let paymentTerms = null;
    if (input.paymentTerms !== undefined && input.paymentTerms !== null) paymentTerms = text(input.paymentTerms, 'paymentTerms', 500);
    const validUntil = parseTimestamp(input.validUntil);
    if (!validUntil || validUntil <= now || validUntil - now > maxValidityDays * 86400000) {
        invalid('validUntil', `Must be an ISO timestamp in the next ${maxValidityDays} days`);
    }
    return {
        specs, pricePaise, advancePaise, balancePaise, leadTime: { minDays: lead.minDays, maxDays: lead.maxDays },
        paymentTerms, validUntil, status: 'sent', createdAt: now
    };
}

// Sends a new quote; a still-open earlier quote is superseded. Allowed until
// the enquiry is accepted, withdrawn or closed.
export const createOwnerQuote = asyncHandler(async (req, res) => {
    const id = enquiryId(req);
    const now = new Date();
    const quote = quoteInput(req, now);
    await expireQuotes({ _id: id }, now);
    const current = await Enquiry.findById(id).select('status quotes').lean();
    if (!current) throw new ApiError(404, 'Enquiry not found');
    if (!openEnquiryStatuses.includes(current.status)) throw conflict('enquiry_not_open', 'This enquiry can no longer be quoted');
    if (current.quotes.length >= maxQuotes) throw conflict('quotes_full', `An enquiry holds at most ${maxQuotes} quotes`);
    const quotes = current.quotes.map(earlier => earlier.status === 'sent' ? { ...earlier, status: 'superseded' } : earlier);
    // Any concurrent decision, expiry or quote changes the status or the count.
    const saved = await withCustomer(Enquiry.findOneAndUpdate(
        { _id: id, status: current.status, quotes: { $size: current.quotes.length } },
        { $set: { status: 'quoted', quotes: [...quotes, quote] } }, { new: true, runValidators: true }), true);
    if (!saved) throw conflict('enquiry_changed', 'The enquiry changed; reload it and try again');
    log('info', 'owner.enquiry_quoted', { quoteCount: saved.quotes.length, defaultAdvance: req.body.advancePaise === undefined });
    return respond(res, { enquiry: ownerEnquiry(saved) }, 201);
});
