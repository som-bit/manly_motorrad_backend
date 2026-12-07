import { Product } from '../models/product.models.js';
import { ApiError } from '../utils/api_error.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { log } from '../utils/logger.js';
import { body, invalid } from '../utils/request-validation.js';
import { shelfStockUpdate, stockProduct, stockProductFields } from '../utils/shelf-inventory.js';

export const updateProductStock = asyncHandler(async (req, res) => {
    const { productId } = req.params;
    if (!/^[a-f0-9]{24}$/i.test(productId)) invalid('productId', 'Must be a product ID');
    const input = body(req, ['stock', 'expectedStock', 'resumeSales']);
    const { stock, expectedStock, resumeSales = false } = input;
    for (const field of ['stock', 'expectedStock']) {
        if (!Number.isSafeInteger(input[field]) || input[field] < 0) invalid(field, 'Must be a nonnegative safe integer');
    }
    if (typeof resumeSales !== 'boolean') invalid('resumeSales', 'Must be a boolean');

    const product = await Product.findOneAndUpdate({ _id: productId, stock: expectedStock },
        shelfStockUpdate(stock, resumeSales), { new: true }).select(stockProductFields).lean();
    if (!product) {
        if (!await Product.exists({ _id: productId })) throw new ApiError(404, 'Product not found');
        const message = 'Product stock changed';
        log('debug', 'owner.stock_conflict', { code: 'stock_changed' });
        throw new ApiError(409, message, [{ field: 'expectedStock', message, code: 'stock_changed' }]);
    }
    log('debug', 'owner.stock_updated', { availability: product.publicCatalog?.availability ?? null });
    res.status(200).json(new ApiResponse(200, { product: stockProduct(product) }));
});
