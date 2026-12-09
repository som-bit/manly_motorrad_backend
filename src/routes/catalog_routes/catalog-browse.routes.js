import { Router } from 'express';
import { getCollection, listCollections, listPublicCategories } from '../../controllers/catalog_controllers/catalog-browse.controller.js';

// Public storefront navigation: categories with published products, and
// published collections.
export const categoryRoutes = Router({ caseSensitive: true });
categoryRoutes.get('/', listPublicCategories);

export const collectionRoutes = Router({ caseSensitive: true });
collectionRoutes.get('/', listCollections);
collectionRoutes.get('/:slug', getCollection);
