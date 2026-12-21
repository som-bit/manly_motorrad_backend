import multer from 'multer';
import {
    afterSalesKinds, afterSalesPhoto, afterSalesReasons, afterSalesStatuses, completeRequest, createAfterSalesRequest, createReturnRequest, customerWithdraw, decideRequest, getAfterSalesRequest, getOwnReturn,
    listAfterSalesRequests, maxAfterSalesPhotos, receiveRequest, requestForRefund, returnEligibility, returnReasons
} from '../services/after-sales/after-sales.service.js';
import { listRefunds, recordRefund, refundMethods, refundStatuses, updateRefund } from '../services/payments/refund.service.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { pageLimit } from '../utils/cursor-page.js';
import { decodedImageMime } from '../utils/image-upload.js';
import { body, invalid, objectIdParam, queryKeys, requireBodyless, text } from '../utils/request-validation.js';
import { productSlug } from '../utils/customer-validation.js';

const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));
const fields = ['kind', 'reason', 'details', 'items'];
const returnFields = ['reason', 'comment', 'items', 'packagingAcknowledged'];

function photoUpload(fieldNames, maxBytes) {
    return multer({ storage: multer.memoryStorage(), limits: {
        fileSize: maxBytes, files: maxAfterSalesPhotos, fields: fieldNames.length, fieldSize: 4096, parts: fieldNames.length + maxAfterSalesPhotos
    } }).array('photos', maxAfterSalesPhotos);
}

function multipartReader(upload, sizeLabel) {
    return (req, res, next) => upload(req, res, error => {
        if (!error) return next();
        if (error.code === 'LIMIT_FILE_SIZE') return next(new ApiError(413, `Each photo must be ${sizeLabel} or smaller`));
        const message = error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE'
            ? `Attach at most ${maxAfterSalesPhotos} photos in the photos field` : 'Invalid upload';
        next(new ApiError(400, 'Invalid request', [{ field: 'photos', message }]));
    });
}

const readAfterSalesMultipart = multipartReader(photoUpload(fields, 4 * 1024 * 1024), '4 MiB');
const readReturnMultipart = multipartReader(photoUpload(returnFields, 5 * 1024 * 1024), '5 MB');

// Accepts multipart/form-data (with photos) or JSON (without).
export function readAfterSalesUpload(req, res, next) {
    if (req.is('application/json')) return next();
    if (!req.is('multipart/form-data')) return next(new ApiError(415, 'Content-Type must be application/json or multipart/form-data'));
    readAfterSalesMultipart(req, res, next);
}

// Returns always carry photos, so only multipart/form-data is accepted.
export function readReturnUpload(req, res, next) {
    if (!req.is('multipart/form-data')) return next(new ApiError(415, 'Content-Type must be multipart/form-data'));
    readReturnMultipart(req, res, next);
}

function oneOf(value, allowed, field) {
    if (!allowed.includes(value)) invalid(field, `Use one of ${allowed.join(', ')}`);
    return value;
}

function itemsInput(value, multipart) {
    if (value === undefined) return undefined;
    let items = value;
    if (multipart) {
        try {
            items = JSON.parse(value);
        } catch {
            invalid('items', 'Must be a JSON array');
        }
    }
    if (!Array.isArray(items) || !items.length || items.length > 50) invalid('items', 'Use 1 to 50 items');
    const seen = new Set();
    return items.map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) invalid(`items.${index}`, 'Must be an object');
        for (const key of Object.keys(item)) if (!['slug', 'quantity'].includes(key)) invalid(`items.${index}.${key}`, 'Unsupported field');
        if (typeof item.slug !== 'string') invalid(`items.${index}.slug`, 'Must be a product slug');
        const slug = productSlug(item.slug);
        if (seen.has(slug)) invalid(`items.${index}.slug`, 'Listed twice');
        seen.add(slug);
        if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) invalid(`items.${index}.quantity`, 'Use a whole number of at least 1');
        return { slug, quantity: item.quantity };
    });
}

async function photosInput(files = []) {
    const photos = [];
    for (const [index, file] of files.entries()) {
        const mime = await decodedImageMime(file.buffer);
        if (!mime) invalid('photos', `Photo ${index + 1} must be a valid JPEG, PNG or WebP image up to 16 megapixels`);
        photos.push({ bytes: file.buffer, mime });
    }
    return photos;
}

const returnAcknowledgement = value => {
    if (value !== 'true' && value !== true) invalid('packagingAcknowledged', 'Must be true: confirm the part will be sent back in its original packaging');
};

export const createReturn = asyncHandler(async (req, res) => {
    const input = body(req, returnFields, ['reason', 'items', 'packagingAcknowledged']);
    returnAcknowledgement(input.packagingAcknowledged);
    const photos = await photosInput(req.files);
    if (!photos.length) invalid('photos', 'Attach 1 to 5 photos of the problem');
    const values = {
        reason: oneOf(input.reason, returnReasons, 'reason'),
        details: input.comment === undefined || input.comment === '' ? null : text(input.comment, 'comment', 1000),
        items: itemsInput(input.items, true), photos
    };
    const request = await createReturnRequest(req.user._id, objectIdParam(req.params.orderId, 'orderId'), values);
    return respond(res, { request }, 201);
});

export const getReturnEligibility = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    return respond(res, { eligibility: await returnEligibility(req.user._id, objectIdParam(req.params.orderId, 'orderId')) });
});

export const listOwnReturns = asyncHandler(async (req, res) => {
    const { status, cursor } = queryKeys(req.query, ['status', 'cursor', 'limit']);
    if (status !== undefined) oneOf(status, afterSalesStatuses, 'status');
    return respond(res, await listAfterSalesRequests({ kind: 'return', status, cursor, limit: pageLimit(req.query.limit, 100, 30), userId: req.user._id }, false));
});

export const getOwnReturnRequest = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    return respond(res, { request: await getOwnReturn(requestId(req), req.user._id) });
});

export const createRequest = asyncHandler(async (req, res) => {
    const multipart = req.is('multipart/form-data');
    const input = body(req, fields);
    const kind = oneOf(input.kind, afterSalesKinds, 'kind');
    const values = {
        kind, reason: oneOf(input.reason, afterSalesReasons, 'reason'),
        details: input.details === undefined || input.details === '' ? null : text(input.details, 'details', 2000),
        items: itemsInput(input.items, multipart), photos: await photosInput(req.files)
    };
    if (kind === 'cancellation' && values.items) invalid('items', 'A cancellation covers the whole order');
    const request = await createAfterSalesRequest(req.user._id, objectIdParam(req.params.orderId, 'orderId'), values);
    return respond(res, { request }, 201);
});

function listQuery(req) {
    const { kind, status, cursor } = queryKeys(req.query, ['kind', 'status', 'cursor', 'limit']);
    if (kind !== undefined) oneOf(kind, afterSalesKinds, 'kind');
    if (status !== undefined) oneOf(status, afterSalesStatuses, 'status');
    return { kind, status, cursor, limit: pageLimit(req.query.limit, 100, 30) };
}

const requestId = req => objectIdParam(req.params.requestId, 'requestId');

export const listOwnRequests = asyncHandler(async (req, res) =>
    respond(res, await listAfterSalesRequests({ ...listQuery(req), userId: req.user._id }, false)));

export const getOwnRequest = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    return respond(res, { request: await getAfterSalesRequest(requestId(req), req.user._id) });
});

export const withdrawOwnRequest = asyncHandler(async (req, res) => {
    requireBodyless(req);
    return respond(res, { request: await customerWithdraw(req.user._id, requestId(req)) });
});

function sendPhoto(owner) {
    return asyncHandler(async (req, res) => {
        const photo = await afterSalesPhoto(requestId(req), objectIdParam(req.params.photoId, 'photoId'), owner ? null : req.user._id);
        res.setHeader('Content-Type', photo.mime);
        res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }).send(photo.bytes);
    });
}
export const getOwnRequestPhoto = sendPhoto(false);
export const getOwnerRequestPhoto = sendPhoto(true);

export const listOwnRefunds = asyncHandler(async (req, res) => {
    const { cursor } = queryKeys(req.query, ['cursor', 'limit']);
    return respond(res, await listRefunds({ userId: req.user._id, cursor, limit: pageLimit(req.query.limit, 100, 30) }, false));
});

export const listOwnerRequests = asyncHandler(async (req, res) => respond(res, await listAfterSalesRequests(listQuery(req), true)));

export const getOwnerRequest = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    return respond(res, { request: await getAfterSalesRequest(requestId(req)) });
});

const noteInput = (value, required) => {
    if (value === undefined && !required) return undefined;
    return text(value, 'note', 1000);
};

export const decideOwnerRequest = asyncHandler(async (req, res) => {
    const input = body(req, ['decision', 'note']);
    const decision = oneOf(input.decision, ['approve', 'reject'], 'decision');
    const note = noteInput(input.note, decision === 'reject') ?? null;
    return respond(res, { request: await decideRequest(req.user, requestId(req), { decision, note }) });
});

export const receiveOwnerRequest = asyncHandler(async (req, res) => {
    const { restock } = body(req, ['restock']);
    if (typeof restock !== 'boolean') invalid('restock', 'Must be true or false');
    return respond(res, { request: await receiveRequest(req.user, requestId(req), { restock }) });
});

export const completeOwnerRequest = asyncHandler(async (req, res) => {
    const input = body(req, ['note']);
    return respond(res, { request: await completeRequest(req.user, requestId(req), { note: noteInput(input.note, false) }) });
});

export const listOwnerRefunds = asyncHandler(async (req, res) => {
    const { status, sourceType, sourceId, cursor } = queryKeys(req.query, ['status', 'sourceType', 'sourceId', 'cursor', 'limit']);
    if (status !== undefined) oneOf(status, refundStatuses, 'status');
    if (sourceType !== undefined) oneOf(sourceType, ['order', 'custom_order'], 'sourceType');
    if (sourceId !== undefined && sourceType === undefined) invalid('sourceType', 'Required with sourceId');
    return respond(res, await listRefunds({
        status, sourceType, sourceId: sourceId === undefined ? undefined : objectIdParam(sourceId, 'sourceId'),
        cursor, limit: pageLimit(req.query.limit, 100, 30)
    }));
});

const optionalText = (value, field, max) => value === undefined ? undefined : value === null ? null : text(value, field, max);

export const createOwnerRefund = asyncHandler(async (req, res) => {
    const input = body(req, ['sourceType', 'sourceId', 'requestId', 'amountPaise', 'method', 'status', 'reference', 'note']);
    const sourceType = oneOf(input.sourceType, ['order', 'custom_order'], 'sourceType');
    const sourceId = objectIdParam(input.sourceId, 'sourceId');
    if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise < 1) invalid('amountPaise', 'Use a whole number of paise, at least 1');
    const values = {
        sourceType, sourceId, amountPaise: input.amountPaise, method: oneOf(input.method, refundMethods, 'method'),
        status: oneOf(input.status, ['pending', 'processed'], 'status'),
        reference: optionalText(input.reference, 'reference', 100) ?? null, note: optionalText(input.note, 'note', 1000) ?? null
    };
    if (input.requestId !== undefined) {
        if (sourceType !== 'order') invalid('requestId', 'Only order refunds cite a request');
        values.requestId = objectIdParam(input.requestId, 'requestId');
        await requestForRefund(values.requestId, sourceId);
    }
    return respond(res, { refund: await recordRefund(req.user, values) }, 201);
});

export const updateOwnerRefund = asyncHandler(async (req, res) => {
    const input = body(req, ['status', 'reference', 'note']);
    if (!Object.keys(input).length) invalid('body', 'Send at least one field');
    return respond(res, {
        refund: await updateRefund(req.user, objectIdParam(req.params.refundId, 'refundId'), {
            status: input.status === undefined ? undefined : oneOf(input.status, ['processed', 'failed'], 'status'),
            reference: optionalText(input.reference, 'reference', 100), note: optionalText(input.note, 'note', 1000)
        })
    });
});
