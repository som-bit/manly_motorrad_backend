import { Router } from 'express';
import { getOwnerDashboard } from '../controllers/owner-dashboard.controller.js';
import { getProductStockHistory, updateProductStock } from '../controllers/owner-inventory.controller.js';
import {
    archiveOwnerProduct, createOwnerProduct, getOwnerProduct, listOwnerProducts, setOwnerProductPublication, updateOwnerProduct,
    updateOwnerProductPrice
} from '../controllers/owner-products.controller.js';
import {
    addOwnerProductImage, createOwnerCategory, createOwnerCollection, deleteOwnerCategory, deleteOwnerCollection,
    getCollectionForOwner, getOwnerStoreSettings, listCollectionsForOwner, listOwnerCategories, readProductImageUpload,
    removeOwnerProductImage, reorderOwnerProductImages, setOwnerCollectionProducts, updateOwnerCategory,
    updateOwnerCollection, updateOwnerProductImage, updateOwnerStoreSettings
} from '../controllers/owner-catalog.controller.js';
import {
    addOwnerCustomOrderNote, cancelOwnerCustomOrder, getOwnerCustomOrder, listOwnerCustomOrders, updateOwnerCustomOrderStatus
} from '../controllers/owner-custom-orders.controller.js';
import { getOwnerOrder, listOwnerOrders, updateOwnerFulfillment } from '../controllers/owner-orders.controller.js';
import {
    addOwnerEnquiryNote, closeOwnerEnquiry, createOwnerQuote, getOwnerEnquiry, getOwnerEnquiryPhoto, listOwnerEnquiries
} from '../controllers/owner-enquiries.controller.js';
import {
    listOwnerInvoices, ownerCustomOrderInvoice, ownerCustomOrderPackingSlip, ownerOrderInvoice, ownerOrderPackingSlip
} from '../controllers/invoices.controller.js';
import {
    completeOwnerRequest, createOwnerRefund, decideOwnerRequest, getOwnerRequest, getOwnerRequestPhoto, listOwnerRefunds,
    listOwnerRequests, receiveOwnerRequest, updateOwnerRefund
} from '../controllers/after-sales.controller.js';
import { listOwnerReviews, moderateOwnerReview } from '../controllers/catalog_controllers/product-reviews.controller.js';
import { putSiteContent } from '../controllers/site-content.controller.js';
import { exportOrdersCsv, getSalesSummary, getTopProducts } from '../controllers/owner-reports.controller.js';
import { previewInstagram } from '../controllers/owner-instagram.controller.js';
import { createOwnerCoupon, deleteOwnerCoupon, getOwnerCoupon, listOwnerCoupons, updateOwnerCoupon } from '../controllers/owner-coupons.controller.js';
import { authenticate, authorize } from '../middlewares/authentication_middleware/authentication.middleware.js';
import { browserMutation, jsonBody, rateLimit } from '../middlewares/authentication_middleware/browser-security.middleware.js';

const router = Router({ caseSensitive: true });
router.get('/dashboard', authenticate, authorize(), getOwnerDashboard);
const ownerWrite = [browserMutation, authenticate, authorize()];
const ownerRead = [authenticate, authorize()];
router.get('/products', authenticate, authorize(), listOwnerProducts);
router.post('/products', ownerWrite, jsonBody, createOwnerProduct);
router.get('/products/:productId', authenticate, authorize(), getOwnerProduct);
router.patch('/products/:productId', ownerWrite, jsonBody, updateOwnerProduct);
router.delete('/products/:productId', ownerWrite, archiveOwnerProduct);
router.patch('/products/:productId/publication', ownerWrite, jsonBody, setOwnerProductPublication);
router.patch('/products/:productId/price', ownerWrite, jsonBody, updateOwnerProductPrice);
router.patch('/products/:productId/stock', ownerWrite, jsonBody, updateProductStock);
router.get('/products/:productId/stock-history', ownerRead, getProductStockHistory);
router.post('/products/:productId/images', ownerWrite, rateLimit('owner-upload', 60, 60_000), readProductImageUpload, addOwnerProductImage);
router.put('/products/:productId/images/order', ownerWrite, jsonBody, reorderOwnerProductImages);
router.patch('/products/:productId/images/:imageId', ownerWrite, jsonBody, updateOwnerProductImage);
router.delete('/products/:productId/images/:imageId', ownerWrite, removeOwnerProductImage);
router.put('/site-content', ownerWrite, jsonBody, putSiteContent);
router.get('/reports/sales-summary', ownerRead, getSalesSummary);
router.get('/reports/top-products', ownerRead, getTopProducts);
router.get('/reports/orders.csv', ownerRead, rateLimit('owner-export', 30, 60_000), exportOrdersCsv);
router.get('/categories', ownerRead, listOwnerCategories);
router.post('/categories', ownerWrite, jsonBody, createOwnerCategory);
router.patch('/categories/:categoryId', ownerWrite, jsonBody, updateOwnerCategory);
router.delete('/categories/:categoryId', ownerWrite, deleteOwnerCategory);
router.get('/collections', ownerRead, listCollectionsForOwner);
router.post('/collections', ownerWrite, jsonBody, createOwnerCollection);
router.get('/collections/:collectionId', ownerRead, getCollectionForOwner);
router.patch('/collections/:collectionId', ownerWrite, jsonBody, updateOwnerCollection);
router.delete('/collections/:collectionId', ownerWrite, deleteOwnerCollection);
router.put('/collections/:collectionId/products', ownerWrite, jsonBody, setOwnerCollectionProducts);
router.get('/coupons', ownerRead, listOwnerCoupons);
router.post('/coupons', ownerWrite, jsonBody, createOwnerCoupon);
router.get('/coupons/:couponId', ownerRead, getOwnerCoupon);
router.patch('/coupons/:couponId', ownerWrite, jsonBody, updateOwnerCoupon);
router.delete('/coupons/:couponId', ownerWrite, deleteOwnerCoupon);
router.get('/settings', ownerRead, getOwnerStoreSettings);
router.patch('/settings', ownerWrite, jsonBody, updateOwnerStoreSettings);
router.get('/orders', authenticate, authorize(), listOwnerOrders);
router.get('/orders/:orderId', authenticate, authorize(), getOwnerOrder);
router.get('/orders/:orderId/invoice', ownerRead, ownerOrderInvoice.json);
router.get('/orders/:orderId/invoice/pdf', ownerRead, ownerOrderInvoice.pdf);
router.get('/orders/:orderId/packing-slip', ownerRead, ownerOrderPackingSlip);
router.get('/custom-orders/:customOrderId/invoice', ownerRead, ownerCustomOrderInvoice.json);
router.get('/custom-orders/:customOrderId/invoice/pdf', ownerRead, ownerCustomOrderInvoice.pdf);
router.get('/custom-orders/:customOrderId/packing-slip', ownerRead, ownerCustomOrderPackingSlip);
router.get('/invoices', ownerRead, listOwnerInvoices);
router.get('/after-sales', ownerRead, listOwnerRequests);
router.get('/after-sales/:requestId', ownerRead, getOwnerRequest);
router.get('/after-sales/:requestId/photos/:photoId', ownerRead, getOwnerRequestPhoto);
router.post('/after-sales/:requestId/decision', ownerWrite, jsonBody, decideOwnerRequest);
router.post('/after-sales/:requestId/receive', ownerWrite, jsonBody, receiveOwnerRequest);
router.post('/after-sales/:requestId/complete', ownerWrite, jsonBody, completeOwnerRequest);
router.get('/refunds', ownerRead, listOwnerRefunds);
router.post('/refunds', ownerWrite, jsonBody, createOwnerRefund);
router.patch('/refunds/:refundId', ownerWrite, jsonBody, updateOwnerRefund);
router.get('/reviews', ownerRead, listOwnerReviews);
router.patch('/reviews/:reviewId', ownerWrite, jsonBody, moderateOwnerReview);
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
