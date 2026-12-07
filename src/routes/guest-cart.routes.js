import { Router } from 'express';
import { getGuestCart, removeGuestCartItem, setGuestCartItem } from '../controllers/guest-cart.controller.js';
import { browserMutation, jsonBody, rateLimit } from '../middlewares/authentication_middleware/browser-security.middleware.js';

// Anonymous cart. No session is required; the cart is identified by the
// manly_guest_cart cookie and merges into the account at sign-in.
const router = Router({ caseSensitive: true });
const writeLimit = rateLimit('guest-cart', 60, 60_000);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(browserMutation);
router.get('/', getGuestCart);
router.put('/:slug', jsonBody, writeLimit, setGuestCartItem);
router.delete('/:slug', writeLimit, removeGuestCartItem);

export default router;
