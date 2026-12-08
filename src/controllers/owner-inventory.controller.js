import { setShelfStock, stockHistory } from '../services/owner/inventory.service.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { pageLimit } from '../utils/cursor-page.js';
import { body, invalid, objectIdParam, queryKeys } from '../utils/request-validation.js';

export const updateProductStock = asyncHandler(async (req, res) => {
    const productId = objectIdParam(req.params.productId, 'productId');
    const input = body(req, ['stock', 'expectedStock', 'resumeSales']);
    const { stock, expectedStock, resumeSales = false } = input;
    for (const field of ['stock', 'expectedStock']) {
        if (!Number.isSafeInteger(input[field]) || input[field] < 0) invalid(field, 'Must be a nonnegative safe integer');
    }
    if (typeof resumeSales !== 'boolean') invalid('resumeSales', 'Must be a boolean');
    const product = await setShelfStock(req.user, productId, { stock, expectedStock, resumeSales });
    res.status(200).json(new ApiResponse(200, { product }));
});

export const getProductStockHistory = asyncHandler(async (req, res) => {
    const productId = objectIdParam(req.params.productId, 'productId');
    const { cursor } = queryKeys(req.query, ['cursor', 'limit']);
    const limit = pageLimit(req.query.limit, 100, 30);
    res.status(200).json(new ApiResponse(200, await stockHistory(productId, { cursor, limit })));
});
