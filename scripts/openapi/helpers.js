// Builders for docs/openapi.json entries. Every response carries X-Request-Id,
// every /api operation documents 404, and writes document the CSRF headers.
const requestId = { 'X-Request-Id': { schema: { type: 'string', format: 'uuid' } } };
const errorSchema = { $ref: '#/components/schemas/Error' };

export const ref = name => ({ $ref: `#/components/schemas/${name}` });
export const objectId = { type: 'string', pattern: '^[0-9a-fA-F]{24}$' };
export const isoDate = { type: 'string', format: 'date-time' };
export const nullable = schema => ({ ...schema, nullable: true });
export const arrayOf = items => ({ type: 'array', items });
export const paise = { type: 'integer', minimum: 0 };
export const slug = { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' };

export function object(properties, required = Object.keys(properties), extra = {}) {
    return { type: 'object', properties, required, additionalProperties: false, ...extra };
}

const errorText = {
    400: 'Invalid request',
    401: 'Authentication required',
    403: 'Not permitted, or browser mutation rejected (Origin / X-Requested-With)',
    404: 'Not found',
    409: 'Conflict',
    413: 'Request body is too large',
    415: 'Content-Type must be application/json',
    429: 'Too many requests',
    503: 'Service temporarily unavailable'
};

function errorResponse(status, description) {
    return {
        description: description ?? errorText[status], headers: requestId,
        content: { 'application/json': { schema: errorSchema, example: { success: false, message: errorText[status], errors: [] } } }
    };
}

function envelope(status, data) {
    return object({
        statusCode: { type: 'integer', enum: [status] }, data,
        message: { type: 'string' }, success: { type: 'boolean', enum: [true] }
    });
}

export const pathParam = (name, schema = objectId) => ({ name, in: 'path', required: true, schema });
export const queryParam = (name, schema, description) => ({ name, in: 'query', required: false, schema, ...(description && { description }) });
export const cursorParams = (max = 100) => [
    queryParam('cursor', { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' }),
    queryParam('limit', { type: 'integer', minimum: 1, maximum: max })
];
const csrfHeaders = [
    { name: 'Origin', in: 'header', required: true, schema: { type: 'string' } },
    { name: 'X-Requested-With', in: 'header', required: true, schema: { type: 'string', enum: ['manly-storefront'] } }
];

// auth: 'owner' | 'customer' | 'session' | 'public'. write adds CSRF headers.
// data: schema of the envelope's data; raw: a full non-JSON 200 response.
// errors: extra statuses, or [status, description] pairs.
export function op({
    tag, summary, description, auth = 'public', write = false, params = [], body, multipart,
    status = 200, data, raw, errors = []
}) {
    const responses = {};
    responses[status] = raw ?? {
        description: summary, headers: requestId,
        content: { 'application/json': { schema: envelope(status, data ?? { nullable: true }) } }
    };
    const statuses = new Map();
    if (params.length || body || multipart) statuses.set(400);
    if (auth !== 'public') statuses.set(401);
    if (auth === 'owner' || auth === 'customer' || write) {
        statuses.set(403, auth === 'owner' ? 'Owner account required or browser mutation rejected'
            : auth === 'customer' ? 'Customer account required or browser mutation rejected' : undefined);
    }
    if (body) statuses.set(415);
    if (body || multipart) statuses.set(413);
    for (const entry of errors) {
        const [code, text] = Array.isArray(entry) ? entry : [entry];
        statuses.set(code, text);
    }
    if (!statuses.has(404)) statuses.set(404);
    for (const [code, text] of [...statuses].sort(([a], [b]) => a - b)) responses[code] = errorResponse(code, text);

    const operation = { tags: [tag], summary };
    if (auth !== 'public') operation.security = [{ sessionCookie: [] }];
    const who = { owner: 'Requires an owner session.', customer: 'Requires a customer session.', session: 'Requires a session.' }[auth];
    operation.description = [who, description].filter(Boolean).join(' ');
    const parameters = [...params, ...(write ? csrfHeaders : [])];
    if (parameters.length) operation.parameters = parameters;
    if (body) operation.requestBody = { required: true, content: { 'application/json': { schema: body } } };
    if (multipart) operation.requestBody = { required: true, content: { 'multipart/form-data': { schema: multipart } } };
    operation.responses = responses;
    return operation;
}

export const binary = (mimes, description) => ({
    description, headers: requestId,
    content: Object.fromEntries(mimes.map(mime => [mime, { schema: { type: 'string', format: 'binary' } }]))
});
