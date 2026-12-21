import { createHash, createHmac } from 'node:crypto';

// AWS Signature Version 4, enough for S3-compatible object calls (Cloudflare R2).
// Pure: no I/O, no clock. The caller passes the time so tests are exact.
const sha256Hex = data => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

export const emptyPayloadHash = sha256Hex('');
export const payloadHash = body => sha256Hex(body ?? '');

// S3 keeps each path segment encoded once; everything outside the unreserved set is escaped.
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const encodePath = path => path.split('/').map(encode).join('/');

const amzDate = date => date.toISOString().replace(/[-:]|\.\d{3}/g, '');

// Returns the headers to send, including Authorization and X-Amz-Date.
// headers must include host. Only the headers given are signed.
export function signRequest({ method, path, query = {}, headers, body, accessKeyId, secretAccessKey, region, service, date }) {
    const stamp = amzDate(date);
    const day = stamp.slice(0, 8);
    const signed = { ...headers, 'x-amz-date': stamp };
    const names = Object.keys(signed).map(name => name.toLowerCase()).sort();
    const lowered = Object.fromEntries(Object.entries(signed).map(([name, value]) => [name.toLowerCase(), String(value).trim().replace(/\s+/g, ' ')]));
    const canonicalQuery = Object.entries(query).map(([k, v]) => [encode(k), encode(v)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${k}=${v}`).join('&');
    const canonical = [
        method, path, canonicalQuery,
        ...names.map(name => `${name}:${lowered[name]}`), '', names.join(';'), lowered['x-amz-content-sha256'] ?? payloadHash(body)
    ].join('\n');
    const scope = `${day}/${region}/${service}/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonical)].join('\n');
    const key = [day, region, service, 'aws4_request'].reduce((k, part) => hmac(k, part), `AWS4${secretAccessKey}`);
    const signature = createHmac('sha256', key).update(toSign).digest('hex');
    return {
        ...signed,
        Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
    };
}
