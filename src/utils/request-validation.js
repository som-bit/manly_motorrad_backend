import { ApiError } from './api_error.js';

export function invalid(field, message) {
    throw new ApiError(400, 'Invalid request', [{ field, message }]);
}
export function body(req, allowed, required = []) {
    const value = req.body;
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('body', 'Must be a JSON object');
    for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(key, 'Unsupported field');
    for (const key of required) {
        if (typeof value[key] !== 'string' || !value[key].trim()) invalid(key, 'Required nonempty string');
    }
    return value;
}
export function text(value, field, max) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max) invalid(field, `Must be a nonempty string of at most ${max} characters`);
    return value.trim();
}
export function email(value, field = 'email') {
    const result = text(value, field, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) invalid(field, 'Must be a valid email address');
    return result;
}
export function password(value) {
    if (typeof value !== 'string' || [...value].length < 8 || Buffer.byteLength(value, 'utf8') > 72) {
        invalid('password', 'Must contain at least 8 characters and at most 72 UTF-8 bytes');
    }
    return value;
}

// Strict ISO-8601 timestamp with an explicit zone; rejects impossible dates.
export function parseTimestamp(value) {
    const match = typeof value === 'string' &&
        /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
    if (!match) return null;
    const [, clock, fraction = '', zone] = match;
    const local = clock + '.' + fraction.padEnd(3, '0');
    const calendar = new Date(local + 'Z');
    if (!Number.isFinite(calendar.getTime()) || calendar.toISOString() !== local + 'Z') return null;
    return zone === 'Z' ? calendar : new Date(local + zone);
}

// For actions whose URL says everything: any request body is rejected.
export function requireBodyless(req) {
    if (Number(req.get('Content-Length')) > 0 || req.get('Transfer-Encoding')) invalid('body', 'Do not send a request body');
}

export function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Query strings: only the allowed keys, each present at most once.
export function queryKeys(query, allowed) {
    for (const [key, value] of Object.entries(query)) {
        if (!allowed.includes(key)) invalid(key, 'Unsupported parameter');
        if (typeof value !== 'string') invalid(key, 'Must occur once as a string');
    }
    return query;
}

export const objectIdPattern = /^[a-f0-9]{24}$/i;
export function objectIdParam(value, field) {
    if (typeof value !== 'string' || !objectIdPattern.test(value)) invalid(field, 'Must be a 24-character hex ID');
    return value.toLowerCase();
}
