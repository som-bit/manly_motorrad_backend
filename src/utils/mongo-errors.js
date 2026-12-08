import { errorKind } from './logger.js';

const duplicateKeyCode = 11000;
const maxMessageLength = 200;

export function isMongoError(error) {
    return /^Mongo/.test(errorKind(error));
}

// Server messages can quote key values (emails, phones) or name hosts. Keep the
// operation and namespace text, drop every literal value and address.
function safeMongoMessage(error) {
    if (error.code === duplicateKeyCode) return 'duplicate key';
    if (typeof error.message !== 'string') return undefined;
    return error.message
        .replace(/mongodb(\+srv)?:\/\/\S+/gi, '<uri>')
        .replace(/"[^"]*"|'[^']*'/g, '<value>')
        .replace(/\{[^{}]*\}/g, '{<redacted>}')
        .replace(/\b[\w.-]+:\d{2,5}\b/g, '<host>')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxMessageLength);
}

export function mongoErrorFields(error) {
    const fields = { kind: errorKind(error) };
    if (Number.isInteger(error?.code)) fields.mongoCode = error.code;
    if (typeof error?.codeName === 'string' && /^[A-Za-z0-9]{1,64}$/.test(error.codeName)) {
        fields.mongoCodeName = error.codeName;
    }
    const message = safeMongoMessage(error ?? {});
    if (message) fields.mongoMessage = message;
    return fields;
}

export function mongoErrorResponse(error) {
    if (error.code === duplicateKeyCode) return { status: 409, message: 'The request conflicts with existing data' };
    return { status: 503, message: 'Database temporarily unavailable' };
}
