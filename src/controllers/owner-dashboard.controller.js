import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { ownerDashboard } from '../services/owner/dashboard.service.js';

export const getOwnerDashboard = asyncHandler(async (_req, res) =>
    res.status(200).json(new ApiResponse(200, await ownerDashboard(), 'Owner dashboard retrieved')));
