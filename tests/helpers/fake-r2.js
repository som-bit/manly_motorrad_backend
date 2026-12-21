import { createHash } from 'node:crypto';
import { signRequest } from '../../src/services/storage/providers/sigv4.js';

// An in-memory stand-in for the R2 S3 API. It checks every request's SigV4
// signature by recomputing it from the request it received, so a wrong
// signing input fails the call the way R2 would (403).
export function fakeR2Fetch({ accessKeyId, secretAccessKey, bucket, accountId }) {
    const objects = new Map();
    const calls = [];
    const host = `${accountId}.r2.cloudflarestorage.com`;
    async function fetchImpl(url, { method, headers, body }) {
        const parsed = new URL(url);
        calls.push(`${method} ${parsed.pathname}`);
        const sent = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
        const expected = signRequest({
            method, path: parsed.pathname, body, accessKeyId, secretAccessKey, region: 'auto', service: 's3',
            date: new Date(Date.UTC(+sent['x-amz-date'].slice(0, 4), +sent['x-amz-date'].slice(4, 6) - 1, +sent['x-amz-date'].slice(6, 8),
                +sent['x-amz-date'].slice(9, 11), +sent['x-amz-date'].slice(11, 13), +sent['x-amz-date'].slice(13, 15))),
            headers: Object.fromEntries(Object.entries(sent).filter(([k]) => !['authorization', 'x-amz-date'].includes(k)).concat([['host', host]]))
        });
        const bodyHash = createHash('sha256').update(body ?? '').digest('hex');
        if (parsed.host !== host || sent.authorization !== expected.Authorization || sent['x-amz-content-sha256'] !== bodyHash) {
            return new Response('SignatureDoesNotMatch', { status: 403 });
        }
        const key = decodeURIComponent(parsed.pathname.slice(`/${bucket}/`.length));
        if (method === 'PUT') { objects.set(key, { bytes: Buffer.from(body), type: sent['content-type'] }); return new Response(null, { status: 200 }); }
        const found = objects.get(key);
        if (method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
        if (!found) return new Response(null, { status: 404 });
        if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(found.bytes.length) } });
        return new Response(found.bytes, { status: 200, headers: { 'content-type': found.type } });
    }
    return { fetchImpl, objects, calls };
}

export const fakeR2Settings = {
    accountId: 'acc123', accessKeyId: 'AKIDFIXTURE', secretAccessKey: 'fixture-secret', bucket: 'photos', publicBaseUrl: 'https://img.shop.test'
};
