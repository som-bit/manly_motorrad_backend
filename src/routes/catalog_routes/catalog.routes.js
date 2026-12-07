import { Router } from 'express';
import { listCatalogProducts, getCatalogProduct } from '../../controllers/catalog_controllers/catalog.controllers.js';
import { getCatalogueImage } from '../../controllers/catalog_controllers/catalog-publish.controller.js';

import { listProductReviews } from '../../controllers/catalog_controllers/product-reviews.controller.js';

const router = Router({ caseSensitive: true });
router.get('/', listCatalogProducts);
router.get('/:slug/image', getCatalogueImage);
router.get('/:slug/reviews', listProductReviews);
router.get('/:slug', getCatalogProduct);
export default router;
