import { isValidObjectId } from "mongoose";
import { ApiError } from "../../utils/api_error.js";
import { ApiResponse } from "../../utils/api_response.js";
import { asyncHandler } from "../../utils/async_handler.js";
import { log } from "../../utils/logger.js";
import { archiveProduct } from "../../services/owner-product.service.js";

// Deprecated: kept for older clients. It archives instead of deleting so orders
// and reviews keep their product; use DELETE /api/owner/products/:productId.
const deleteProduct = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!isValidObjectId(id) || !/^[a-f0-9]{24}$/i.test(id)) {
        throw new ApiError(400, 'Invalid product ID');
    }
    res.set('Deprecation', 'true');
    res.set('Link', `</api/owner/products/${id}>; rel="successor-version"`);
    log('debug', 'product.legacy_delete_used');
    if (!await archiveProduct(id, req.user)) {
        throw new ApiError(404, 'Product not found');
    }
    res.status(200).json(new ApiResponse(200, null, 'Product deleted successfully'));
});

export { deleteProduct };
