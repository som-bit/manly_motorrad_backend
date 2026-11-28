import { Router } from 'express';
import { listCatalogProducts, getCatalogProduct } from '../../controllers/catalog_controllers/catalog.controllers.js';
import { getCatalogueImage } from '../../controllers/catalog_controllers/catalog-publish.controller.js';

const router = Router();
router.get('/', listCatalogProducts);
router.get('/:slug/image', getCatalogueImage);
router.get('/:slug', getCatalogProduct);
export default router;
