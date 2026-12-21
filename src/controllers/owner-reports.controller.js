import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { istRange } from '../utils/ist-range.js';
import { invalid, queryKeys } from '../utils/request-validation.js';
import { orderCsv, salesSummary, topProducts } from '../services/owner/reports.service.js';

const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));
const range = (req, extra = []) => {
    const query = queryKeys(req.query, ['from', 'to', ...extra]);
    return { query, range: istRange(query) };
};

export const getSalesSummary = asyncHandler(async (req, res) =>
    respond(res, await salesSummary(range(req).range)));

export const getTopProducts = asyncHandler(async (req, res) => {
    const { query, range: dates } = range(req, ['limit']);
    const limit = query.limit ?? '10';
    if (!/^[1-9][0-9]*$/.test(limit) || Number(limit) > 50) invalid('limit', 'Must be a whole number from 1 to 50');
    return respond(res, await topProducts(dates, Number(limit)));
});

export const exportOrdersCsv = asyncHandler(async (req, res) => {
    const { range: dates } = range(req);
    res.set({
        'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="orders-${dates.fromDate}_to_${dates.toDate}.csv"`
    });
    for await (const chunk of orderCsv(dates)) res.write(chunk);
    res.end();
});
