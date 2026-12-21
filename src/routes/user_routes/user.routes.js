import { Router } from 'express';
import { createUser, login, logout, currentUser, updateProfile, forgotPassword, resetPassword, changePassword } from '../../controllers/user_controllers/user.controllers.js';
import {
    listAddresses, createAddress, updateAddress, deleteAddress, setDefaultAddress,
    getWishlist, addToWishlist, removeFromWishlist, moveWishlistToCart, getCart, setCartItem, removeCartItem, quoteCheckout
} from '../../controllers/user_controllers/customer-collections.controller.js';
import { getOwnReview, saveOwnReview, deleteOwnReview } from '../../controllers/catalog_controllers/product-reviews.controller.js';
import { acceptQuote, createEnquiry, declineQuote, getEnquiry, getEnquiryPhoto, listEnquiries, readEnquiryUpload, withdrawEnquiry } from '../../controllers/user_controllers/customer-enquiries.controller.js';
import {
    getCustomOrder, listCustomOrders, resumeCustomOrderPayment, verifyCustomOrderPayment
} from '../../controllers/user_controllers/customer-custom-orders.controller.js';
import { cancelOrder, getOrder, listOrders, resumeOrder, startPayment, verifyOrder } from '../../controllers/user_controllers/customer-orders.controller.js';
import { customerCustomOrderInvoice, customerOrderInvoice } from '../../controllers/invoices.controller.js';
import {
    createRequest, getOwnRequest, getOwnRequestPhoto, listOwnRefunds, listOwnRequests, readAfterSalesUpload, createReturn, getReturnEligibility, listOwnReturns, getOwnReturnRequest, readReturnUpload, withdrawOwnRequest
} from '../../controllers/after-sales.controller.js';
import { authenticate, requireCustomer } from '../../middlewares/authentication_middleware/authentication.middleware.js';
import { browserMutation, couponAttemptLimit, jsonBody, rateLimit } from '../../middlewares/authentication_middleware/browser-security.middleware.js';

const router = Router({ caseSensitive: true });
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(browserMutation);
router.post('/register', jsonBody, rateLimit('register', 5, 3600000), createUser);
router.post('/login', jsonBody, rateLimit('login', 10, 900000), login);
router.post('/logout', (req, res, next) => {
    if (req.get('Content-Type') || Number(req.get('Content-Length')) > 0 || req.get('Transfer-Encoding')) return jsonBody(req, res, next);
    next();
}, logout);
router.get('/me', authenticate, currentUser);
router.patch('/me', authenticate, rateLimit('customer-write', 120, 60_000), jsonBody, updateProfile);
const customerOnly = [authenticate, requireCustomer];
// Every other customer write shares one generous per-client budget.
const customerWrite = [...customerOnly, rateLimit('customer-write', 120, 60_000)];
// Payment callbacks call Razorpay; each group shares one per-client budget.
const orderPaymentLimit = rateLimit('order-payment', 30, 60_000);
const customPaymentLimit = rateLimit('custom-order-payment', 30, 60_000);
router.get('/me/addresses', customerOnly, listAddresses);
router.post('/me/addresses', customerWrite, jsonBody, createAddress);
router.patch('/me/addresses/:addressId', customerWrite, jsonBody, updateAddress);
router.delete('/me/addresses/:addressId', customerWrite, deleteAddress);
router.put('/me/addresses/:addressId/default', customerWrite, setDefaultAddress);
router.get('/me/wishlist', customerOnly, getWishlist);
router.put('/me/wishlist/:slug', customerWrite, addToWishlist);
router.delete('/me/wishlist/:slug', customerWrite, removeFromWishlist);
router.post('/me/wishlist/:slug/move-to-cart', customerWrite, moveWishlistToCart);
router.get('/me/cart', customerOnly, getCart);
router.put('/me/cart/:slug', customerWrite, jsonBody, setCartItem);
router.delete('/me/cart/:slug', customerWrite, removeCartItem);
router.post('/me/checkout/quote', customerOnly, jsonBody, rateLimit('checkout-quote', 120, 60_000), couponAttemptLimit(), quoteCheckout);
router.post('/me/checkout/payment', customerOnly, jsonBody, rateLimit('checkout-payment', 20, 60_000), couponAttemptLimit(), startPayment);
router.get('/me/orders', customerOnly, listOrders);
router.get('/me/orders/:orderId', customerOnly, getOrder);
router.get('/me/orders/:orderId/invoice', customerOnly, customerOrderInvoice.json);
router.get('/me/orders/:orderId/invoice/pdf', customerOnly, customerOrderInvoice.pdf);
router.post('/me/orders/:orderId/resume', customerOnly, orderPaymentLimit, resumeOrder);
router.post('/me/orders/:orderId/verify', customerOnly, jsonBody, orderPaymentLimit, verifyOrder);
router.post('/me/orders/:orderId/cancel', customerOnly, orderPaymentLimit, cancelOrder);
router.post('/me/enquiries', customerOnly, rateLimit('enquiry', 10, 3600000), readEnquiryUpload, createEnquiry);
router.get('/me/enquiries', customerOnly, listEnquiries);
router.get('/me/enquiries/:enquiryId', customerOnly, getEnquiry);
router.get('/me/enquiries/:enquiryId/photos/:photoId', customerOnly, getEnquiryPhoto);
router.post('/me/enquiries/:enquiryId/withdraw', customerWrite, withdrawEnquiry);
router.post('/me/enquiries/:enquiryId/quotes/:quoteId/accept', customerWrite, jsonBody, acceptQuote);
router.post('/me/enquiries/:enquiryId/quotes/:quoteId/decline', customerWrite, jsonBody, declineQuote);
router.get('/me/custom-orders', customerOnly, listCustomOrders);
router.get('/me/custom-orders/:customOrderId', customerOnly, getCustomOrder);
router.get('/me/custom-orders/:customOrderId/invoice', customerOnly, customerCustomOrderInvoice.json);
router.get('/me/custom-orders/:customOrderId/invoice/pdf', customerOnly, customerCustomOrderInvoice.pdf);
router.post('/me/custom-orders/:customOrderId/payments/:stage/resume', customerOnly, customPaymentLimit, resumeCustomOrderPayment);
router.post('/me/custom-orders/:customOrderId/payments/:stage/verify', customerOnly, jsonBody, customPaymentLimit, verifyCustomOrderPayment);
router.post('/me/orders/:orderId/after-sales', customerOnly, rateLimit('after-sales', 10, 3600000), readAfterSalesUpload, createRequest);
router.get('/me/orders/:orderId/return-eligibility', customerOnly, getReturnEligibility);
router.post('/me/orders/:orderId/returns', customerOnly, rateLimit('returns', 10, 3600000), readReturnUpload, createReturn);
router.get('/me/returns', customerOnly, listOwnReturns);
router.get('/me/returns/:requestId', customerOnly, getOwnReturnRequest);
router.get('/me/after-sales', customerOnly, listOwnRequests);
router.get('/me/after-sales/:requestId', customerOnly, getOwnRequest);
router.post('/me/after-sales/:requestId/withdraw', customerWrite, withdrawOwnRequest);
router.get('/me/after-sales/:requestId/photos/:photoId', customerOnly, getOwnRequestPhoto);
router.get('/me/refunds', customerOnly, listOwnRefunds);
router.get('/me/reviews/:slug', customerOnly, getOwnReview);
router.put('/me/reviews/:slug', customerOnly, jsonBody, rateLimit('review-write', 30, 3600000), saveOwnReview);
router.delete('/me/reviews/:slug', customerWrite, deleteOwnReview);
router.post('/change-password', authenticate, jsonBody, rateLimit('change-password', 10, 900000), changePassword);
router.post('/forgot-password', jsonBody, rateLimit('forgot', 5, 3600000), forgotPassword);
router.post('/reset-password', jsonBody, rateLimit('reset', 10, 900000), resetPassword);
export default router;
