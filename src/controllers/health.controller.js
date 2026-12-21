import { asyncHandler } from '../utils/async_handler.js';
import { queryKeys } from '../utils/request-validation.js';
import { healthStatus } from '../services/health/health.service.js';

// Plain JSON like /healthz: 200 when the database answers, 503 when it does not.
export const getHealth = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    const health = await healthStatus();
    res.set('Cache-Control', 'no-store').status(health.status === 'ok' ? 200 : 503).json(health);
});
