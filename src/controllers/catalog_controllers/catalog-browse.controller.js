import { listCategories } from '../../services/catalog/category.service.js';
import { getPublicCollection, listPublicCollections } from '../../services/catalog/collection.service.js';
import { publishedProductImage } from '../../services/catalog/product-media.service.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { productSlug } from '../../utils/customer-validation.js';
import { invalid, queryKeys } from '../../utils/request-validation.js';
import { serialize } from '../../services/catalog/catalog.service.js';

const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));

export const listPublicCategories = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    const categories = await listCategories({ publishedOnly: true });
    return respond(res, {
        categories: categories.map(({ id, name, slug, description, parentId, productCount }) =>
            ({ id, name, slug, description, parentId, productCount }))
    });
});

export const listCollections = asyncHandler(async (req, res) => {
    const { featured } = queryKeys(req.query, ['featured']);
    if (featured !== undefined && featured !== 'true') invalid('featured', 'Use true to list featured collections only');
    return respond(res, { collections: await listPublicCollections({ featured: featured === 'true' }) });
});

export const getCollection = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    const collection = await getPublicCollection(productSlug(req.params.slug), product => serialize(product));
    if (!collection) throw new ApiError(404, 'Collection not found');
    return respond(res, { collection });
});

export const getProductImage = asyncHandler(async (req, res) => {
    const slug = productSlug(req.params.slug);
    if (!/^[a-f0-9]{24}$/.test(req.params.imageId)) invalid('imageId', 'Must be a photo ID');
    const image = await publishedProductImage(slug, req.params.imageId);
    if (!image) throw new ApiError(404, 'Photo not found');
    res.setHeader('Content-Type', image.mime);
    res.set('X-Content-Type-Options', 'nosniff')
        .set('Cache-Control', 'no-store').send(image.bytes);
});
