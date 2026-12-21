import multer from 'multer';
import { createCategory, deleteCategory, listCategories, updateCategory } from '../services/catalog/category.service.js';
import {
    createCollection, deleteCollection, getOwnerCollection, listOwnerCollections, setCollectionProducts, updateCollection
} from '../services/catalog/collection.service.js';
import {
    addProductImage, removeProductImage, reorderProductImages, updateProductImage
} from '../services/catalog/product-media.service.js';
import { getOwnerSettings, updateOwnerSettings } from '../services/owner/store-settings.service.js';
import { maxFlatShippingPaise, priceModes } from '../services/shipping/shipping.service.js';
import { isIndianPincode } from '../utils/customer-validation.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { body, email, invalid, objectIdParam, requireBodyless, text } from '../utils/request-validation.js';
import { gstinPattern, gstStates } from '../services/invoices/gst.js';

const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));

function optionalText(value, field, max) {
    if (value === undefined) return undefined;
    if (value === null || (typeof value === 'string' && !value.trim())) return null;
    return text(value, field, max);
}

function whole(value, field, min, max, nullable = false) {
    if (nullable && value === null) return null;
    if (!Number.isSafeInteger(value) || value < min || value > max) {
        invalid(field, `Use a whole number from ${min} to ${max}${nullable ? ', or null' : ''}`);
    }
    return value;
}

function flag(value, field) {
    if (typeof value !== 'boolean') invalid(field, 'Must be a boolean');
    return value;
}

const defined = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

// Categories
const categoryId = req => objectIdParam(req.params.categoryId, 'categoryId');

function categoryInput(input, creating) {
    const fields = defined({
        name: input.name === undefined && !creating ? undefined : text(input.name, 'name', 100),
        description: optionalText(input.description, 'description', 1000),
        parentId: input.parentId === undefined ? undefined : input.parentId === null ? null : objectIdParam(input.parentId, 'parentId'),
        sortOrder: input.sortOrder === undefined ? undefined : whole(input.sortOrder, 'sortOrder', 0, 10000)
    });
    if (!creating && !Object.keys(fields).length) invalid('body', 'At least one category field is required');
    return fields;
}

const categoryFields = ['name', 'description', 'parentId', 'sortOrder'];
export const listOwnerCategories = asyncHandler(async (req, res) =>
    respond(res, { categories: await listCategories() }));
export const createOwnerCategory = asyncHandler(async (req, res) =>
    respond(res, { category: await createCategory(req.user, categoryInput(body(req, categoryFields, ['name']), true)) }, 201));
export const updateOwnerCategory = asyncHandler(async (req, res) => {
    const id = categoryId(req);
    return respond(res, { category: await updateCategory(req.user, id, categoryInput(body(req, categoryFields), false)) });
});
export const deleteOwnerCategory = asyncHandler(async (req, res) => {
    requireBodyless(req);
    await deleteCategory(req.user, categoryId(req));
    return respond(res, null);
});

// Collections
const collectionId = req => objectIdParam(req.params.collectionId, 'collectionId');
const collectionFields = ['name', 'description', 'published', 'featured', 'featuredRank'];

function collectionInput(input, creating) {
    const fields = defined({
        name: input.name === undefined && !creating ? undefined : text(input.name, 'name', 120),
        description: optionalText(input.description, 'description', 2000),
        published: input.published === undefined ? undefined : flag(input.published, 'published'),
        featured: input.featured === undefined ? undefined : flag(input.featured, 'featured'),
        featuredRank: input.featuredRank === undefined ? undefined : whole(input.featuredRank, 'featuredRank', 0, 10000, true)
    });
    if (!creating && !Object.keys(fields).length) invalid('body', 'At least one collection field is required');
    return fields;
}

export const listCollectionsForOwner = asyncHandler(async (req, res) =>
    respond(res, { collections: await listOwnerCollections() }));
export const getCollectionForOwner = asyncHandler(async (req, res) =>
    respond(res, { collection: await getOwnerCollection(collectionId(req)) }));
export const createOwnerCollection = asyncHandler(async (req, res) =>
    respond(res, { collection: await createCollection(req.user, collectionInput(body(req, collectionFields, ['name']), true)) }, 201));
export const updateOwnerCollection = asyncHandler(async (req, res) => {
    const id = collectionId(req);
    return respond(res, { collection: await updateCollection(req.user, id, collectionInput(body(req, collectionFields), false)) });
});
export const setOwnerCollectionProducts = asyncHandler(async (req, res) => {
    const id = collectionId(req);
    const { productIds } = body(req, ['productIds']);
    if (!Array.isArray(productIds)) invalid('productIds', 'Must be a list of product IDs');
    const ids = productIds.map((value, index) => objectIdParam(value, `productIds.${index}`));
    return respond(res, { collection: await setCollectionProducts(req.user, id, ids) });
});
export const deleteOwnerCollection = asyncHandler(async (req, res) => {
    requireBodyless(req);
    await deleteCollection(req.user, collectionId(req));
    return respond(res, null);
});

// Product gallery
const productId = req => objectIdParam(req.params.productId, 'productId');
const imageId = req => {
    const { imageId: id } = req.params;
    if (id !== 'legacy' && !/^[a-f0-9]{24}$/.test(id)) invalid('imageId', 'Must be a photo ID');
    return id;
};
const upload = multer({ storage: multer.memoryStorage(), limits: {
    fileSize: 4 * 1024 * 1024, files: 1, fields: 1, fieldSize: 1024, parts: 2
} }).single('photo');

export function readProductImageUpload(req, res, next) {
    if (!req.is('multipart/form-data')) return next(new ApiError(415, 'Use multipart/form-data'));
    upload(req, res, error => {
        if (!error) return next();
        const code = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        next(new ApiError(code, code === 413 ? 'Photo must be 4 MiB or smaller' : 'Invalid photo upload'));
    });
}

export const addOwnerProductImage = asyncHandler(async (req, res) => {
    const id = productId(req);
    for (const key of Object.keys(req.body ?? {})) if (key !== 'alt') invalid(key, 'Unsupported field');
    const alt = text(req.body?.alt, 'alt', 150);
    if (!req.file?.buffer?.length) invalid('photo', 'Upload a JPEG, PNG, or WebP photo');
    return respond(res, { product: await addProductImage(req.user, id, { bytes: req.file.buffer, alt }) }, 201);
});
export const updateOwnerProductImage = asyncHandler(async (req, res) => {
    const id = productId(req);
    const photo = imageId(req);
    const alt = text(body(req, ['alt'], ['alt']).alt, 'alt', 150);
    return respond(res, { product: await updateProductImage(req.user, id, photo, { alt }) });
});
export const removeOwnerProductImage = asyncHandler(async (req, res) => {
    requireBodyless(req);
    return respond(res, { product: await removeProductImage(req.user, productId(req), imageId(req)) });
});
export const reorderOwnerProductImages = asyncHandler(async (req, res) => {
    const id = productId(req);
    const { imageIds } = body(req, ['imageIds']);
    if (!Array.isArray(imageIds) || imageIds.some(value => typeof value !== 'string')) invalid('imageIds', 'Must be a list of photo IDs');
    return respond(res, { product: await reorderProductImages(req.user, id, imageIds) });
});

// Owner settings
export const getOwnerStoreSettings = asyncHandler(async (req, res) =>
    respond(res, { settings: await getOwnerSettings() }));
const gstRates = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28];

function invoiceSettingsInput(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('invoice', 'Must be an object');
    const out = {};
    const nullableText = (key, max) => value[key] === null ? null : text(value[key], `invoice.${key}`, max);
    for (const key of Object.keys(value)) {
        const field = `invoice.${key}`;
        if (key === 'legalName') out[field] = nullableText(key, 200);
        else if (key === 'terms') out[field] = nullableText(key, 1000);
        else if (key === 'phone') out[field] = nullableText(key, 20);
        else if (key === 'email') out[field] = value.email === null ? null : email(value.email, field);
        else if (key === 'gstin') {
            const gstin = value.gstin === null ? null : text(value.gstin, field, 15).toUpperCase();
            if (gstin && !gstinPattern.test(gstin)) invalid(field, 'Must be a 15-character GSTIN');
            out[field] = gstin;
        } else if (key === 'stateCode') {
            if (value.stateCode !== null && !Object.hasOwn(gstStates, value.stateCode)) invalid(field, 'Must be a two-digit GST state code');
            out[field] = value.stateCode;
        } else if (key === 'hsnCode' || key === 'shippingSac') {
            if (value[key] !== null && (typeof value[key] !== 'string' || !/^[0-9]{4,8}$/.test(value[key]))) invalid(field, 'Use 4 to 8 digits, or null');
            out[field] = value[key];
        } else if (key === 'gstRatePercent') {
            if (value.gstRatePercent !== null && !gstRates.includes(value.gstRatePercent)) invalid(field, `Use one of ${gstRates.join(', ')}, or null`);
            out[field] = value.gstRatePercent;
        } else if (key === 'prefix') {
            if (typeof value.prefix !== 'string' || !/^[A-Z0-9]{1,8}$/.test(value.prefix)) invalid(field, 'Use 1 to 8 capital letters or digits');
            out[field] = value.prefix;
        } else if (key === 'addressLines') {
            if (!Array.isArray(value.addressLines) || value.addressLines.length > 5) invalid(field, 'Use at most 5 lines');
            out[field] = value.addressLines.map((line, index) => text(line, `${field}.${index}`, 200));
        } else invalid(field, 'Unsupported field');
    }
    const gstin = out['invoice.gstin'], stateCode = out['invoice.stateCode'];
    if (gstin && stateCode && gstin.slice(0, 2) !== stateCode) invalid('invoice.stateCode', 'Must match the GSTIN state');
    return out;
}

const maxServiceablePincodes = 1000;

// 'ALL_INDIA', a list of PIN codes, or null. Stored as one string.
function serviceablePincodesInput(value, field) {
    if (value === null || value === 'ALL_INDIA') return value;
    if (!Array.isArray(value) || !value.length || value.length > maxServiceablePincodes || !value.every(isIndianPincode)) {
        invalid(field, `Use "ALL_INDIA", a list of 1 to ${maxServiceablePincodes} six-digit PIN code strings, or null`);
    }
    return [...new Set(value)].join(',');
}

function shippingSettingsInput(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('shipping', 'Must be an object');
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
        const field = `shipping.${key}`;
        if (key === 'priceMode') {
            if (entry !== null && !priceModes.includes(entry)) invalid(field, `Use one of ${priceModes.join(', ')}, or null`);
            out[field] = entry;
        } else if (key === 'flatShippingPaise') out[field] = whole(entry, field, 0, maxFlatShippingPaise, true);
        else if (key === 'serviceablePincodes') out[field] = serviceablePincodesInput(entry, field);
        else invalid(field, 'Unsupported field');
    }
    return out;
}

export const updateOwnerStoreSettings = asyncHandler(async (req, res) => {
    const input = body(req, ['lowStockThreshold', 'returnWindowDays', 'invoice', 'shipping']);
    if (!Object.keys(input).length) invalid('body', 'At least one setting is required');
    const updates = {};
    if ('lowStockThreshold' in input) updates.lowStockThreshold = whole(input.lowStockThreshold, 'lowStockThreshold', 0, 100000);
    if ('returnWindowDays' in input) updates.returnWindowDays = whole(input.returnWindowDays, 'returnWindowDays', 0, 365);
    if ('invoice' in input) Object.assign(updates, invoiceSettingsInput(input.invoice));
    if ('shipping' in input) Object.assign(updates, shippingSettingsInput(input.shipping));
    return respond(res, { settings: await updateOwnerSettings(req.user, updates) });
});
