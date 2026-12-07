import { Enquiry, enquiryStatuses, maxOwnerNotes, openEnquiryStatuses } from '../models/enquiry.model.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { cursorFilter, cursorPage, newestFirst, pageLimit } from '../utils/cursor-page.js';
import { ownerEnquiry, ownerEnquirySummary } from '../utils/enquiry-projections.js';
import { log } from '../utils/logger.js';
import { body, invalid, text } from '../utils/request-validation.js';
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

function conflict(code, message) {
    log('debug', 'owner.enquiry_conflict', { code });
    return new ApiError(409, message, [{ field: 'enquiry', message, code }]);
}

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
    const rows = await withCustomer(Enquiry.find(filter).sort(newestFirst).limit(limit + 1), false);
    const { page, nextCursor } = cursorPage(rows, limit);
    log('debug', 'owner.enquiries_listed', { resultCount: page.length, filtered: status !== undefined });
    return respond(res, { enquiries: page.map(ownerEnquirySummary), nextCursor });
});

export const getOwnerEnquiry = asyncHandler(async (req, res) =>
    respond(res, { enquiry: ownerEnquiry(await requireEnquiry(enquiryId(req))) }));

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
    const saved = await withCustomer(Enquiry.findOneAndUpdate({ _id: id, status: { $in: openEnquiryStatuses } },
        { $set: { status: 'closed', closedReason: reason } }, { new: true, runValidators: true }), true);
    if (saved) {
        log('debug', 'owner.enquiry_closed');
        return respond(res, { enquiry: ownerEnquiry(saved) });
    }
    const current = await requireEnquiry(id);
    if (current.status === 'closed') return respond(res, { enquiry: ownerEnquiry(current) });
    throw conflict('enquiry_not_open', 'This enquiry can no longer be closed');
});
