import express, { Router } from 'express';
import { receiveWhatsappWebhook, verifyWhatsappWebhook } from '../controllers/whatsapp-webhook.controller.js';
import { rateLimit } from '../middlewares/authentication_middleware/browser-security.middleware.js';

// Mounted before cookie parsing, the JSON parser and the /api gate: Meta signs
// the raw body and sends no session or browser markers. Meta sends a sent,
// delivered and read callback per message, so the limit is generous.
const router = Router({ caseSensitive: true });
const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
const limit = rateLimit('whatsapp-webhook', 1200, 60_000);
router.get('/', noStore, limit, verifyWhatsappWebhook);
router.post('/', noStore, limit, express.raw({ type: 'application/json', limit: '256kb' }), receiveWhatsappWebhook);

export default router;
