import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { pageLimit } from '../utils/cursor-page.js';
import { ownerEnquiry, ownerEnquirySummary } from '../utils/enquiry-projections.js';
import {
    addOwnerNote, closeEnquiry, enquiryForOwner, enquiryStatuses, listEnquiriesForOwner, quoteLimits, sendQuote
} from '../services/custom-orders/enquiry.service.js';
import { log } from '../utils/logger.js';
import { body, invalid, parseTimestamp, text } from '../utils/request-validation.js';
import { sendEnquiryPhoto } from './user_controllers/customer-enquiries.controller.js';

const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));

function enquiryId(req) {
    if (!/^[a-f0-9]{24}$/i.test(req.params.enquiryId)) invalid('enquiryId', 'Must be an enquiry ID');
    return req.params.enquiryId;
}

export const listOwnerEnquiries = asyncHandler(async (req, res) => {
    for (const [key, value] of Object.entries(req.query)) {
        if (!['status', 'cursor', 'limit'].includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    const { status, cursor } = req.query;
    if (status !== undefined && !enquiryStatuses.includes(status)) invalid('status', 'Invalid enquiry status');
    const limit = pageLimit(req.query.limit, 100, 30);
    const { page, nextCursor } = await listEnquiriesForOwner({ status, cursor, limit });
    log('debug', 'owner.enquiries_listed', { resultCount: page.length, filtered: status !== undefined });
    return respond(res, { enquiries: page.map(ownerEnquirySummary), nextCursor });
});

export const getOwnerEnquiry = asyncHandler(async (req, res) => {
    return respond(res, { enquiry: ownerEnquiry(await enquiryForOwner(enquiryId(req))) });
});

export const getOwnerEnquiryPhoto = asyncHandler(async (req, res) =>
    sendEnquiryPhoto(res, { _id: enquiryId(req) }, req.params.photoId));

export const addOwnerEnquiryNote = asyncHandler(async (req, res) => {
    const id = enquiryId(req);
    const note = text(body(req, ['text'], ['text']).text, 'text', 2000);
    return respond(res, { enquiry: ownerEnquiry(await addOwnerNote(id, note)) }, 201);
});

export const closeOwnerEnquiry = asyncHandler(async (req, res) => {
    const id = enquiryId(req);
    const reason = text(body(req, ['reason'], ['reason']).reason, 'reason', 500);
    return respond(res, { enquiry: ownerEnquiry(await closeEnquiry(id, reason)) });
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
    const saved = await sendQuote(id, quote, now);
    log('info', 'owner.enquiry_quoted', { quoteCount: saved.quotes.length, defaultAdvance: req.body.advancePaise === undefined });
    return respond(res, { enquiry: ownerEnquiry(saved) }, 201);
});
