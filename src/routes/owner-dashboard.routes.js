import { Router } from 'express';
import { getOwnerDashboard } from '../controllers/owner-dashboard.controller.js';
import { updateProductStock } from '../controllers/owner-inventory.controller.js';
import { getOwnerOrder, listOwnerOrders, updateOwnerFulfillment } from '../controllers/owner-orders.controller.js';
import { previewInstagram } from '../controllers/owner-instagram.controller.js';
import { authenticate, authorize } from '../middlewares/authentication_middleware/authentication.middleware.js';
import { browserMutation, jsonBody, rateLimit } from '../middlewares/authentication_middleware/browser-security.middleware.js';

const router = Router();
router.get('/dashboard', authenticate, authorize(), getOwnerDashboard);
router.patch('/products/:productId/stock', browserMutation, authenticate, authorize(), jsonBody, updateProductStock);
router.get('/orders', authenticate, authorize(), listOwnerOrders);
router.get('/orders/:orderId', authenticate, authorize(), getOwnerOrder);
router.patch('/orders/:orderId/fulfillment', browserMutation, authenticate, authorize(), jsonBody, updateOwnerFulfillment);
router.post('/instagram/preview', browserMutation, authenticate, authorize(), jsonBody,
    rateLimit('instagram-preview', 15, 60_000), previewInstagram);

export default router;
