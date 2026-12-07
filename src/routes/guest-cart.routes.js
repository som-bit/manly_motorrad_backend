import { Router } from 'express';
import { checkServiceability, getGuestCart, quoteGuestCart, removeGuestCartItem, setGuestCartItem } from '../controllers/guest-cart.controller.js';
import { listOffers } from '../controllers/owner-coupons.controller.js';
import { browserMutation, couponAttemptLimit, jsonBody, rateLimit } from '../middlewares/authentication_middleware/browser-security.middleware.js';

// Anonymous cart. No session is required; the cart is identified by the
// manly_guest_cart cookie and merges into the account at sign-in.
const router = Router({ caseSensitive: true });
const writeLimit = rateLimit('guest-cart', 60, 60_000);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(browserMutation);
router.get('/', getGuestCart);
router.post('/quote', jsonBody, rateLimit('guest-cart-quote', 60, 60_000), couponAttemptLimit(10), quoteGuestCart);
router.put('/:slug', jsonBody, writeLimit, setGuestCartItem);
router.delete('/:slug', writeLimit, removeGuestCartItem);

export default router;

// Public checkout helpers that need no cart or session.
export const checkoutRoutes = Router({ caseSensitive: true });
checkoutRoutes.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
checkoutRoutes.get('/serviceability', rateLimit('serviceability', 120, 60_000), checkServiceability);
checkoutRoutes.get('/offers', listOffers);
