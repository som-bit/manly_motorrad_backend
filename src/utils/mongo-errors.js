import { errorKind } from './logger.js';

const duplicateKeyCode = 11000;
const maxMessageLength = 200;
// Server codes that mean the database cannot serve right now, not that the query is wrong.
// 13/18: the app's database user lost access, an outage from the client's side.
const unavailableCodes = new Set([6, 7, 13, 18, 89, 91, 189, 262, 9001, 10107, 11600, 11602, 13435, 13436]);
const unavailableLabels = ['TransientTransactionError', 'RetryableWriteError', 'ResetPool'];
// Driver errors whose message names hosts or addresses; they are logged by kind only.
const connectionKinds = /^Mongo(ose)?(Network|NetworkTimeout|ServerSelection|Topology|TopologyClosed|NotConnected|Parse)Error$/;

export function isMongoError(error) {
    return /^Mongo/.test(errorKind(error));
}

function isUnavailable(error) {
    if (connectionKinds.test(errorKind(error))) return true;
    if (unavailableCodes.has(error.code)) return true;
    if (typeof error.hasErrorLabel === 'function' && unavailableLabels.some(label => error.hasErrorLabel(label))) return true;
    return errorKind(error) === 'MongooseError' && /buffering timed out/.test(error.message);
}

// Server messages can quote key values (emails, phones) or name hosts. Keep the
// operation and namespace text, drop every literal value and address.
function safeMongoMessage(error) {
    if (error.code === duplicateKeyCode) return 'duplicate key';
    if (connectionKinds.test(errorKind(error)) || typeof error.message !== 'string') return undefined;
    return error.message
        .replace(/mongodb(\+srv)?:\/\/\S+/gi, '<uri>')
        .replace(/"[^"]*"|'[^']*'/g, '<value>')
        .replace(/\{[^{}]*\}/g, '{<redacted>}')
        .replace(/\b[\w-]+(\.[\w-]+){2,}(:\d{2,5})?\b/g, '<host>')
        .replace(/\b[\w.-]+:\d{2,5}\b/g, '<host>')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxMessageLength);
}

function indexKeys(error) {
    if (error.code !== duplicateKeyCode || !error.keyPattern || typeof error.keyPattern !== 'object') return undefined;
    const keys = Object.keys(error.keyPattern).filter(key => /^[A-Za-z0-9_.]{1,64}$/.test(key));
    return keys.length ? keys : undefined;
}

export function mongoErrorFields(error) {
    const fields = { kind: errorKind(error) };
    if (Number.isInteger(error?.code)) fields.mongoCode = error.code;
    if (typeof error?.codeName === 'string' && /^[A-Za-z0-9]{1,64}$/.test(error.codeName)) {
        fields.mongoCodeName = error.codeName;
    }
    const message = safeMongoMessage(error ?? {});
    if (message) fields.mongoMessage = message;
    const keys = indexKeys(error ?? {});
    if (keys) fields.mongoIndexKeys = keys;
    return fields;
}

// null: not a database condition the client can act on; the caller answers 500.
export function mongoErrorResponse(error) {
    if (!isMongoError(error)) return null;
    if (error.code === duplicateKeyCode) return { status: 409, message: 'The request conflicts with existing data' };
    if (isUnavailable(error)) return { status: 503, message: 'Database temporarily unavailable' };
    return null;
}
