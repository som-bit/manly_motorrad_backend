import multer from 'multer';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { pageLimit } from '../../utils/cursor-page.js';
import { customerEnquiry } from '../../utils/enquiry-projections.js';
import {
    acceptQuote as acceptEnquiryQuote, createEnquiry as saveEnquiry, customerEnquiryById, declineQuote as declineEnquiryQuote,
    enquiryFinishes, enquiryPhoto, listEnquiriesForCustomer, maxEnquiryPhotos, withdrawEnquiry as withdrawOwnEnquiry
} from '../../services/custom-orders/enquiry.service.js';
import { customerCustomOrder } from '../../utils/custom-order-projections.js';
import { decodedImageMime } from '../../utils/image-upload.js';
import { optInFlag } from '../../utils/customer-validation.js';
import { body, invalid, requireBodyless, text } from '../../utils/request-validation.js';
import { keyFor } from '../catalog_controllers/catalog-publish.controller.js';

const enquiryFields = ['modelName', 'year', 'part', 'finish', 'finishNote', 'notes', 'whatsappOptIn'];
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
        values: {
            bike: { modelName, modelKey, year: Number(input.year) }, part, finish: input.finish, finishNote,
            notes: optional(input.notes, 'notes', 2000)
        },
        // Consent travels with the enquiry but is stored on the customer, never on the enquiry.
        whatsappOptIn: input.whatsappOptIn === undefined ? undefined : optInFlag(input.whatsappOptIn, 'whatsappOptIn', { text: true })
    };
}

// Decodes each uploaded photo; the stored type comes from the bytes.
async function photoInputs(files) {
    const photos = [];
    for (const [index, file] of (files ?? []).entries()) {
        const mime = await decodedImageMime(file.buffer);
        if (!mime) invalid('photos', `Photo ${index + 1} must be a valid JPEG, PNG or WebP image up to 16 megapixels`);
        photos.push({ bytes: file.buffer, mime });
    }
    return photos;
}

export const createEnquiry = asyncHandler(async (req, res) => {
    const { values, whatsappOptIn } = enquiryInput(req);
    const photos = await photoInputs(req.files);
    const enquiry = await saveEnquiry(req.user._id, values, photos, { whatsappOptIn });
    return respond(res, { enquiry: customerEnquiry(enquiry) }, 201);
});

function enquiryId(req) {
    if (!objectId.test(req.params.enquiryId)) invalid('enquiryId', 'Must be an enquiry ID');
    return req.params.enquiryId;
}

const ownedEnquiry = req => customerEnquiryById(req.user._id, enquiryId(req));

export const listEnquiries = asyncHandler(async (req, res) => {
    for (const [key, value] of Object.entries(req.query)) {
        if (!['cursor', 'limit'].includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    const limit = pageLimit(req.query.limit, 50, 20);
    const { page, nextCursor } = await listEnquiriesForCustomer(req.user._id, { cursor: req.query.cursor, limit });
    return respond(res, { enquiries: page.map(customerEnquiry), nextCursor });
});

export const getEnquiry = asyncHandler(async (req, res) =>
    respond(res, { enquiry: customerEnquiry(await ownedEnquiry(req)) }));

// Shared with the owner inbox: sends one stored photo of an enquiry.
export async function sendEnquiryPhoto(res, enquiryFilter, photoId) {
    if (!objectId.test(photoId)) invalid('photoId', 'Must be a photo ID');
    const photo = await enquiryPhoto(enquiryFilter, photoId);
    res.set({ 'Content-Type': photo.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' })
        .send(photo.bytes);
}

export const getEnquiryPhoto = asyncHandler(async (req, res) =>
    sendEnquiryPhoto(res, { _id: enquiryId(req), user: req.user._id }, req.params.photoId));

export const withdrawEnquiry = asyncHandler(async (req, res) => {
    requireBodyless(req);
    return respond(res, { enquiry: customerEnquiry(await withdrawOwnEnquiry(req.user._id, enquiryId(req))) });
});

function quoteId(req) {
    if (!objectId.test(req.params.quoteId)) invalid('quoteId', 'Must be a quote ID');
    return req.params.quoteId.toLowerCase();
}

export const acceptQuote = asyncHandler(async (req, res) => {
    const { addressId } = body(req, ['addressId'], ['addressId']);
    if (!objectId.test(addressId)) invalid('addressId', 'Must be an address ID');
    const id = enquiryId(req);
    const qid = quoteId(req);
    const { enquiry, order } = await acceptEnquiryQuote(req.user._id, id, qid, addressId.toLowerCase());
    return respond(res, { enquiry: customerEnquiry(enquiry), customOrder: customerCustomOrder(order) });
});

export const declineQuote = asyncHandler(async (req, res) => {
    const input = body(req, ['reason']);
    const declineReason = optional(input.reason, 'reason', 500);
    const saved = await declineEnquiryQuote(req.user._id, enquiryId(req), quoteId(req), declineReason);
    return respond(res, { enquiry: customerEnquiry(saved) });
});
