import mongoose from 'mongoose';
import multer from 'multer';
import { Enquiry, enquiryFinishes, maxEnquiryPhotos, openEnquiryStatuses } from '../../models/enquiry.model.js';
import { EnquiryPhoto } from '../../models/enquiry-photo.model.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { cursorFilter, cursorPage, newestFirst, pageLimit } from '../../utils/cursor-page.js';
import { customerEnquiry } from '../../utils/enquiry-projections.js';
import { expireQuotes, quoteConflict } from '../../utils/enquiry-quotes.js';
import { User } from '../../models/user.model.js';
import { customerCustomOrder } from '../../utils/custom-order-projections.js';
import { ensureCustomOrder } from '../../utils/custom-orders.js';
import { decodedImageMime } from '../../utils/image-upload.js';
import { errorKind, log } from '../../utils/logger.js';
import { body, invalid, requireBodyless, text } from '../../utils/request-validation.js';
import { keyFor } from '../catalog_controllers/catalog-publish.controller.js';

const enquiryFields = ['modelName', 'year', 'part', 'finish', 'finishNote', 'notes'];
const photoBytes = 4 * 1024 * 1024;
const objectId = /^[a-f0-9]{24}$/i;
const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));

const upload = multer({ storage: multer.memoryStorage(), limits: {
    fileSize: photoBytes, files: maxEnquiryPhotos, fields: enquiryFields.length, fieldSize: 4096,
    parts: enquiryFields.length + maxEnquiryPhotos
} }).array('photos', maxEnquiryPhotos);

export function readEnquiryUpload(req, res, next) {
    if (!req.is('multipart/form-data')) return next(new ApiError(415, 'Use multipart/form-data'));
    upload(req, res, error => {
        if (!error) return next();
        if (error.code === 'LIMIT_FILE_SIZE') return next(new ApiError(413, 'Each photo must be 4 MiB or smaller'));
        const message = ['LIMIT_FILE_COUNT', 'LIMIT_UNEXPECTED_FILE'].includes(error.code)
            ? `Attach at most ${maxEnquiryPhotos} photos in the photos field` : 'Invalid enquiry upload';
        next(new ApiError(400, 'Invalid request', [{ field: 'photos', message }]));
    });
}

function optional(value, field, max) {
    if (value === undefined || (typeof value === 'string' && !value.trim())) return null;
    return text(value, field, max);
}

function enquiryInput(req) {
    const input = body(req, enquiryFields);
    const modelName = text(input.modelName, 'modelName', 100);
    const modelKey = keyFor(modelName);
    if (!modelKey) invalid('modelName', 'Include letters or numbers in the model name');
    const latestYear = new Date().getUTCFullYear() + 1;
    if (typeof input.year !== 'string' || !/^\d{4}$/.test(input.year) || Number(input.year) < 1950 || Number(input.year) > latestYear) {
        invalid('year', `Use a year from 1950 to ${latestYear}`);
    }
    const part = text(input.part, 'part', 120);
    if (!enquiryFinishes.includes(input.finish)) invalid('finish', `Use one of ${enquiryFinishes.join(', ')}`);
    const finishNote = optional(input.finishNote, 'finishNote', 200);
    if (input.finish === 'other' && !finishNote) invalid('finishNote', 'Describe the finish when choosing other');
    if (input.finish !== 'other' && finishNote) invalid('finishNote', 'Only the other finish takes a note');
    return {
        bike: { modelName, modelKey, year: Number(input.year) }, part, finish: input.finish, finishNote,
        notes: optional(input.notes, 'notes', 2000)
    };
}

async function photoDocuments(files, enquiry, user) {
    const photos = [];
    for (const [index, file] of (files ?? []).entries()) {
        const mime = await decodedImageMime(file.buffer);
        if (!mime) invalid('photos', `Photo ${index + 1} must be a valid JPEG, PNG or WebP image up to 16 megapixels`);
        photos.push({ _id: new mongoose.Types.ObjectId(), enquiry, user, bytes: file.buffer, mime });
    }
    return photos;
}

export const createEnquiry = asyncHandler(async (req, res) => {
    const values = enquiryInput(req);
    const _id = new mongoose.Types.ObjectId();
    const photos = await photoDocuments(req.files, _id, req.user._id);
    if (photos.length) await EnquiryPhoto.insertMany(photos);
    let enquiry;
    try {
        enquiry = await Enquiry.create({ _id, user: req.user._id, ...values, photoIds: photos.map(photo => photo._id) });
    } catch (error) {
        if (photos.length) await EnquiryPhoto.deleteMany({ enquiry: _id }).catch(cleanup =>
            log('warn', 'enquiry.photo_cleanup_failed', { kind: errorKind(cleanup) }));
        throw error;
    }
    log('info', 'enquiry.created', { photoCount: photos.length, finish: values.finish });
    return respond(res, { enquiry: customerEnquiry(enquiry.toObject()) }, 201);
});

function enquiryId(req) {
    if (!objectId.test(req.params.enquiryId)) invalid('enquiryId', 'Must be an enquiry ID');
    return req.params.enquiryId;
}

async function ownedEnquiry(req) {
    await expireQuotes({ _id: enquiryId(req), user: req.user._id });
    const enquiry = await Enquiry.findOne({ _id: enquiryId(req), user: req.user._id }).lean();
    if (!enquiry) throw new ApiError(404, 'Enquiry not found');
    return enquiry;
}

export const listEnquiries = asyncHandler(async (req, res) => {
    for (const [key, value] of Object.entries(req.query)) {
        if (!['cursor', 'limit'].includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    const limit = pageLimit(req.query.limit, 50, 20);
    const filter = { user: req.user._id };
    if (req.query.cursor !== undefined) filter.$or = cursorFilter(req.query.cursor);
    await expireQuotes({ user: req.user._id });
    const rows = await Enquiry.find(filter).sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return respond(res, { enquiries: page.map(customerEnquiry), nextCursor });
});

export const getEnquiry = asyncHandler(async (req, res) =>
    respond(res, { enquiry: customerEnquiry(await ownedEnquiry(req)) }));

// Shared with the owner inbox: sends one stored photo of an enquiry.
export async function sendEnquiryPhoto(res, enquiryFilter, photoId) {
    if (!objectId.test(photoId)) invalid('photoId', 'Must be a photo ID');
    const enquiry = await Enquiry.findOne({ ...enquiryFilter, photoIds: photoId }).select('_id').lean();
    const photo = enquiry && await EnquiryPhoto.findOne({ _id: photoId, enquiry: enquiry._id });
    if (!photo) throw new ApiError(404, 'Photo not found');
    res.set({ 'Content-Type': photo.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' })
        .send(photo.bytes);
}

export const getEnquiryPhoto = asyncHandler(async (req, res) =>
    sendEnquiryPhoto(res, { _id: enquiryId(req), user: req.user._id }, req.params.photoId));

export const withdrawEnquiry = asyncHandler(async (req, res) => {
    requireBodyless(req);
    const filter = { _id: enquiryId(req), user: req.user._id };
    await expireQuotes(filter);
    const saved = await Enquiry.findOneAndUpdate({ ...filter, status: { $in: openEnquiryStatuses } },
        { $set: { status: 'withdrawn', 'quotes.$[live].status': 'canceled' } },
        { new: true, arrayFilters: [{ 'live.status': 'sent' }] }).lean();
    if (saved) {
        log('info', 'enquiry.withdrawn');
        return respond(res, { enquiry: customerEnquiry(saved) });
    }
    const current = await ownedEnquiry(req);
    if (current.status === 'withdrawn') return respond(res, { enquiry: customerEnquiry(current) });
    const message = 'This enquiry can no longer be withdrawn';
    throw new ApiError(409, message, [{ field: 'enquiry', message, code: 'enquiry_not_open' }]);
});

function quoteId(req) {
    if (!objectId.test(req.params.quoteId)) invalid('quoteId', 'Must be a quote ID');
    return req.params.quoteId.toLowerCase();
}

// Records the customer's decision on a live quote. The quote must still be
// the enquiry's open quote and within its validity when the write lands.
async function decideQuote(req, decision, fields, alreadyDone) {
    const id = enquiryId(req);
    const qid = quoteId(req);
    const now = new Date();
    await expireQuotes({ _id: id, user: req.user._id }, now);
    const set = { status: decision, 'quotes.$.status': decision, 'quotes.$.decidedAt': now };
    for (const [key, value] of Object.entries(fields)) set[`quotes.$.${key}`] = value;
    const saved = await Enquiry.findOneAndUpdate({
        _id: id, user: req.user._id, status: 'quoted',
        quotes: { $elemMatch: { _id: qid, status: 'sent', validUntil: { $gt: now } } }
    }, { $set: set }, { new: true, runValidators: true }).lean();
    if (saved) {
        log('info', `enquiry.quote_${decision}`);
        return saved;
    }
    const current = await ownedEnquiry(req);
    const quote = current.quotes?.find(entry => String(entry._id) === qid);
    if (!quote) throw new ApiError(404, 'Quote not found');
    if (quote.status === decision && alreadyDone(quote)) return current;
    throw quoteConflict(current, quote);
}

export const acceptQuote = asyncHandler(async (req, res) => {
    const { addressId } = body(req, ['addressId'], ['addressId']);
    if (!objectId.test(addressId)) invalid('addressId', 'Must be an address ID');
    const address = addressId.toLowerCase();
    enquiryId(req);
    quoteId(req);
    const user = await User.findById(req.user._id).select('+savedAddresses').lean();
    const delivery = user?.savedAddresses?.find(entry => String(entry._id) === address);
    if (!delivery) throw new ApiError(404, 'Address not found');
    const saved = await decideQuote(req, 'accepted', { addressId: address }, quote => String(quote.addressId) === address);
    const order = await ensureCustomOrder(saved, delivery);
    return respond(res, { enquiry: customerEnquiry(saved), customOrder: customerCustomOrder(order) });
});

export const declineQuote = asyncHandler(async (req, res) => {
    const input = body(req, ['reason']);
    const declineReason = optional(input.reason, 'reason', 500);
    const saved = await decideQuote(req, 'declined', { declineReason }, () => true);
    return respond(res, { enquiry: customerEnquiry(saved) });
});
