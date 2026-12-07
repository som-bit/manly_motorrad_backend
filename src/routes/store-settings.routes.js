import { Router } from 'express';
import { getStoreSettings, updateStoreSettings } from '../controllers/store-settings.controller.js';
import { authenticate, authorize } from '../middlewares/authentication_middleware/authentication.middleware.js';
import { browserMutation, jsonBody } from '../middlewares/authentication_middleware/browser-security.middleware.js';
const router = Router({ caseSensitive: true });
router.use(browserMutation);
router.get('/', getStoreSettings);
router.patch('/', authenticate, authorize(), jsonBody, updateStoreSettings);
export default router;
