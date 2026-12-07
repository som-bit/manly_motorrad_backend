import { Router } from "express";
import { readCatalogueUpload, publishCatalogueProduct } from '../../controllers/catalog_controllers/catalog-publish.controller.js';
import { deleteProduct } from '../../controllers/product_controllers/product.controllers.js';
import { authenticate, authorize } from '../../middlewares/authentication_middleware/authentication.middleware.js';
import { browserMutation } from '../../middlewares/authentication_middleware/browser-security.middleware.js';

// The owner product API lives under /api/owner/products. Only publishing and
// the deprecated delete remain here.
const router = Router({ caseSensitive: true });
router.use(browserMutation);
router.post('/publish', authenticate, authorize(true), readCatalogueUpload, publishCatalogueProduct);
router.delete('/delete/:id', authenticate, authorize(true), deleteProduct);

export default router;
