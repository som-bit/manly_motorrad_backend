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
