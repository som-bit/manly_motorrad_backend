import { invalid, parseTimestamp } from './request-validation.js';

// Opaque newest-first cursor over (createdAt, _id), base64url-encoded JSON.
const idPattern = /^[a-f0-9]{24}$/i;

export function cursorFilter(cursor, message = 'Invalid cursor') {
    const field = 'cursor';
    if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(cursor)) invalid(field, message);
    const decoded = Buffer.from(cursor, 'base64url');
    let value;
    try {
        value = JSON.parse(decoded.toString('utf8'));
    } catch {
        invalid(field, message);
    }
    if (decoded.toString('base64url') !== cursor || !Array.isArray(value) || value.length !== 2 ||
        typeof value[1] !== 'string' || !idPattern.test(value[1])) invalid(field, message);
    const createdAt = parseTimestamp(value[0]);
    if (!createdAt) invalid(field, message);
    return [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: value[1] } }];
}

// rows were fetched with limit + 1; returns the page and the cursor after it.
export function cursorPage(rows, limit) {
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > page.length
        ? Buffer.from(JSON.stringify([last.createdAt.toISOString(), String(last._id)])).toString('base64url') : null;
    return { page, nextCursor };
}

export function pageLimit(value, max, fallback) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || Number(value) > max) {
        invalid('limit', `Must be a whole number from 1 to ${max}`);
    }
    return Number(value);
}

export const newestFirst = { createdAt: -1, _id: -1 };
