import { Router } from 'express';
import { getOwnerDashboard } from '../controllers/owner-dashboard.controller.js';
import { updateProductStock } from '../controllers/owner-inventory.controller.js';
import {
    archiveOwnerProduct, getOwnerProduct, listOwnerProducts, setOwnerProductPublication, updateOwnerProduct,
    updateOwnerProductPrice
} from '../controllers/owner-products.controller.js';
import {
    addOwnerCustomOrderNote, cancelOwnerCustomOrder, getOwnerCustomOrder, listOwnerCustomOrders, updateOwnerCustomOrderStatus
} from '../controllers/owner-custom-orders.controller.js';
import { getOwnerOrder, listOwnerOrders, updateOwnerFulfillment } from '../controllers/owner-orders.controller.js';
import {
    addOwnerEnquiryNote, closeOwnerEnquiry, createOwnerQuote, getOwnerEnquiry, getOwnerEnquiryPhoto, listOwnerEnquiries
} from '../controllers/owner-enquiries.controller.js';
import { previewInstagram } from '../controllers/owner-instagram.controller.js';
import { authenticate, authorize } from '../middlewares/authentication_middleware/authentication.middleware.js';
import { browserMutation, jsonBody, rateLimit } from '../middlewares/authentication_middleware/browser-security.middleware.js';

const router = Router({ caseSensitive: true });
router.get('/dashboard', authenticate, authorize(), getOwnerDashboard);
const ownerWrite = [browserMutation, authenticate, authorize()];
router.get('/products', authenticate, authorize(), listOwnerProducts);
router.get('/products/:productId', authenticate, authorize(), getOwnerProduct);
router.patch('/products/:productId', ownerWrite, jsonBody, updateOwnerProduct);
router.delete('/products/:productId', ownerWrite, archiveOwnerProduct);
router.patch('/products/:productId/publication', ownerWrite, jsonBody, setOwnerProductPublication);
router.patch('/products/:productId/price', ownerWrite, jsonBody, updateOwnerProductPrice);
router.patch('/products/:productId/stock', ownerWrite, jsonBody, updateProductStock);
router.get('/orders', authenticate, authorize(), listOwnerOrders);
router.get('/orders/:orderId', authenticate, authorize(), getOwnerOrder);
router.patch('/orders/:orderId/fulfillment', browserMutation, authenticate, authorize(), jsonBody, updateOwnerFulfillment);
router.get('/custom-orders', authenticate, authorize(), listOwnerCustomOrders);
router.get('/custom-orders/:customOrderId', authenticate, authorize(), getOwnerCustomOrder);
router.patch('/custom-orders/:customOrderId/status', ownerWrite, jsonBody, updateOwnerCustomOrderStatus);
router.post('/custom-orders/:customOrderId/notes', ownerWrite, jsonBody, addOwnerCustomOrderNote);
router.post('/custom-orders/:customOrderId/cancel', ownerWrite, jsonBody, cancelOwnerCustomOrder);
router.get('/enquiries', authenticate, authorize(), listOwnerEnquiries);
router.get('/enquiries/:enquiryId', authenticate, authorize(), getOwnerEnquiry);
router.get('/enquiries/:enquiryId/photos/:photoId', authenticate, authorize(), getOwnerEnquiryPhoto);
router.post('/enquiries/:enquiryId/notes', ownerWrite, jsonBody, addOwnerEnquiryNote);
router.post('/enquiries/:enquiryId/close', ownerWrite, jsonBody, closeOwnerEnquiry);
router.post('/enquiries/:enquiryId/quotes', ownerWrite, jsonBody, createOwnerQuote);
router.post('/instagram/preview', browserMutation, authenticate, authorize(), jsonBody,
    rateLimit('instagram-preview', 15, 60_000), previewInstagram);

export default router;
