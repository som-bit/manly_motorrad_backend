import express, { Router } from 'express';
import { razorpayWebhook } from '../controllers/razorpay-webhook.controller.js';

// Mounted before cookie parsing, the JSON parser and the /api gate: Razorpay
// signs the raw body and sends no session or browser markers.
const router = Router({ caseSensitive: true });
router.post('/', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    express.raw({ type: 'application/json', limit: '64kb' }), razorpayWebhook);

export default router;
