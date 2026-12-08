import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { catalogSorts, findCatalogProduct, listCatalog } from '../../services/catalog/catalog.service.js';

const keyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function invalid(field, message) {
    throw new ApiError(400, 'Invalid catalogue query', [{ field, message }]);
}

function parseQuery(query) {
    for (const [key, value] of Object.entries(query)) {
        if (!['model', 'category', 'q', 'sort', 'page', 'limit', 'featured'].includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    const integer = (key, fallback, max) => {
        if (query[key] === undefined) return fallback;
        const n = Number(query[key]);
        if (!/^[1-9][0-9]*$/.test(query[key]) || !Number.isSafeInteger(n) || n > max) {
            invalid(key, `Must be an integer from 1 to ${max}`);
        }
        return n;
    };
    const page = integer('page', 1, Number.MAX_SAFE_INTEGER);
    const limit = integer('limit', 12, 100);
    if (!Number.isSafeInteger((page - 1) * limit)) invalid('page', 'Page offset is too large');
    if (query.model !== undefined && !keyPattern.test(query.model)) invalid('model', 'Must be a lowercase model key');
    if (query.category !== undefined && !/^[a-fA-F0-9]{24}$/.test(query.category)) invalid('category', 'Must be a category ID');
    const sort = query.sort ?? 'featured';
    if (!catalogSorts.includes(sort)) invalid('sort', `Use one of ${catalogSorts.join(', ')}`);
    const criteria = { model: query.model, category: query.category };
    if (query.featured !== undefined) {
        if (query.featured !== 'true') invalid('featured', 'Use true to list featured products only');
        criteria.featured = true;
    }
    if (query.q !== undefined) {
        const term = query.q.trim();
        if (!term || term.length > 100) invalid('q', 'Must be 1 to 100 characters');
        criteria.q = term;
    }
    return { page, limit, sort, criteria };
}

export const listCatalogProducts = asyncHandler(async (req, res) => {
    res.status(200).json(new ApiResponse(200, await listCatalog(parseQuery(req.query)), 'Catalogue products retrieved successfully'));
});

export const getCatalogProduct = asyncHandler(async (req, res) => {
    if (!keyPattern.test(req.params.slug)) throw new ApiError(400, 'Invalid product slug');
    if (Object.keys(req.query).length) invalid(Object.keys(req.query)[0], 'Unsupported parameter');
    const product = await findCatalogProduct(req.params.slug);
    if (!product) throw new ApiError(404, 'Product not found');
    res.status(200).json(new ApiResponse(200, product, 'Catalogue product retrieved successfully'));
});
