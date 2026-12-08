import {
    archiveProduct, createProduct, editableFields, getProduct, listProducts, ownerProduct, publicationStates,
    setPrice, setPublication, updateProduct
} from '../services/catalog/owner-product.service.js';
import { lowStockFilter, storeLowStockThreshold } from '../services/owner/inventory.service.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { body, invalid, objectIdParam, parseTimestamp, queryKeys, text } from '../utils/request-validation.js';

const respond = (res, data, status = 200) => res.status(status).json(new ApiResponse(status, data));
const productId = req => objectIdParam(req.params.productId, 'productId');

function wholeParam(value, field, max) {
    if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || Number(value) > max) {
        invalid(field, `Must be a whole number from 1 to ${max}`);
    }
    return Number(value);
}

function booleanParam(value, field) {
    if (value === undefined) return undefined;
    if (value !== 'true' && value !== 'false') invalid(field, 'Must be true or false');
    return value === 'true';
}

export const listOwnerProducts = asyncHandler(async (req, res) => {
    const { state, q, page = '1', limit = '20', featured, lowStock } =
        queryKeys(req.query, ['state', 'q', 'page', 'limit', 'featured', 'lowStock']);
    if (state !== undefined && !publicationStates.includes(state)) invalid('state', 'Invalid publication state');
    const onlyLowStock = booleanParam(lowStock, 'lowStock');
    return respond(res, await listProducts({
        state, q: q === undefined ? undefined : text(q, 'q', 100), featured: booleanParam(featured, 'featured'),
        lowStock: onlyLowStock ? lowStockFilter(await storeLowStockThreshold()) : undefined,
        page: wholeParam(page, 'page', 10_000), limit: wholeParam(limit, 'limit', 100)
    }));
});

export const getOwnerProduct = asyncHandler(async (req, res) =>
    respond(res, { product: await getProduct(productId(req)) }));

const createFields = ['name', 'category', 'description', 'sku', 'price'];
const maxPriceRupees = 9_999_999_999.99;

function rupees(value, field, nullable = false) {
    if (nullable && value === null) return null;
    const paise = typeof value === 'number' ? Math.round(value * 100) : NaN;
    if (!Number.isFinite(value) || value < 0 || value > maxPriceRupees || Math.abs(value * 100 - paise) > 1e-6) {
        invalid(field, `Must be a rupee amount from 0 to ${maxPriceRupees} with at most two decimals${nullable ? ', or null' : ''}`);
    }
    return paise / 100;
}

export const createOwnerProduct = asyncHandler(async (req, res) => {
    const input = body(req, createFields, ['name', 'category']);
    const sku = input.sku === undefined || input.sku === null ? null : text(input.sku, 'sku', 40).toUpperCase();
    if (sku && !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(sku)) invalid('sku', 'Use up to 40 letters, digits, hyphens or underscores');
    const description = input.description === undefined || input.description === null || !String(input.description).trim()
        ? null : text(input.description, 'description', 2000);
    const product = await createProduct(req.user, {
        name: text(input.name, 'name', 120), category: text(input.category, 'category', 100), description, sku,
        price: input.price === undefined ? null : rupees(input.price, 'price', true)
    });
    return respond(res, { product }, 201);
});

export const updateOwnerProduct = asyncHandler(async (req, res) => {
    const id = productId(req);
    const input = body(req, [...editableFields, 'expectedUpdatedAt']);
    const expected = parseTimestamp(input.expectedUpdatedAt);
    if (!expected) invalid('expectedUpdatedAt', 'Must be the product\'s updatedAt as an ISO timestamp');
    const { expectedUpdatedAt: _expected, ...changes } = input;
    if (!Object.keys(changes).length) invalid('body', 'At least one product field is required');
    return respond(res, { product: await updateProduct(req.user, id, changes, expected) });
});

export const setOwnerProductPublication = asyncHandler(async (req, res) => {
    const id = productId(req);
    const { state } = body(req, ['state']);
    if (state !== 'published' && state !== 'unpublished') invalid('state', 'Use published or unpublished');
    return respond(res, { product: await setPublication(req.user, id, state) });
});

export const updateOwnerProductPrice = asyncHandler(async (req, res) => {
    const id = productId(req);
    const input = body(req, ['amount', 'expectedAmount']);
    if (!('expectedAmount' in input)) invalid('expectedAmount', 'Required: the current price amount, or null');
    const amount = rupees(input.amount, 'amount');
    const expectedAmount = rupees(input.expectedAmount, 'expectedAmount', true);
    return respond(res, { product: await setPrice(req.user, id, amount, expectedAmount) });
});

export const archiveOwnerProduct = asyncHandler(async (req, res) => {
    const saved = await archiveProduct(productId(req), req.user);
    if (!saved) throw new ApiError(404, 'Product not found');
    return respond(res, { product: ownerProduct(saved) });
});
