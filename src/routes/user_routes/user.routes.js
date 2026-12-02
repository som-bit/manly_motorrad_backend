import { Router } from 'express';
import { createUser, login, logout, currentUser, updateProfile, forgotPassword, resetPassword, changePassword } from '../../controllers/user_controllers/user.controllers.js';
import { authenticate } from '../../middlewares/authentication_middleware/authentication.middleware.js';
import { browserMutation, jsonBody, rateLimit } from '../../middlewares/authentication_middleware/browser-security.middleware.js';

const router = Router();
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(browserMutation);
router.post('/register', jsonBody, rateLimit('register', 5, 3600000), createUser);
router.post('/login', jsonBody, rateLimit('login', 10, 900000), login);
router.post('/logout', (req, res, next) => {
    if (req.get('Content-Type') || Number(req.get('Content-Length')) > 0 || req.get('Transfer-Encoding')) return jsonBody(req, res, next);
    next();
}, logout);
router.get('/me', authenticate, currentUser);
router.patch('/me', authenticate, jsonBody, updateProfile);
router.post('/change-password', authenticate, jsonBody, rateLimit('change-password', 10, 900000), changePassword);
router.post('/forgot-password', jsonBody, rateLimit('forgot', 5, 3600000), forgotPassword);
router.post('/reset-password', jsonBody, rateLimit('reset', 10, 900000), resetPassword);
export default router;
