import { errorKind, log } from '../../../utils/logger.js';
import { ApiError } from '../../../utils/api_error.js';
import { emptyPayloadHash, encodePath, payloadHash, signRequest } from './sigv4.js';

const keyOf = (productId, imageId, hash, thumbnail) => `products/${productId}/${imageId}/${hash}${thumbnail ? '-600' : ''}.webp`;

// Cloudflare R2 over its S3-compatible API: plain fetch and SigV4, no SDK.
// fetchImpl is injectable so tests run against an in-memory fake.
export function createR2Provider({ accountId, accessKeyId, secretAccessKey, bucket, publicBaseUrl }, { fetchImpl = fetch, now = () => new Date() } = {}) {
    const host = `${accountId}.r2.cloudflarestorage.com`;

    async function call(method, key, { body, contentType } = {}) {
        const path = `/${bucket}/${encodePath(key)}`;
        const headers = signRequest({
            method, path, body, accessKeyId, secretAccessKey, region: 'auto', service: 's3', date: now(),
            headers: {
                host, 'x-amz-content-sha256': body ? payloadHash(body) : emptyPayloadHash,
                ...(contentType && { 'content-type': contentType, 'cache-control': 'public, max-age=31536000, immutable' })
            }
        });
        delete headers.host;
        try {
            return await fetchImpl(`https://${host}${path}`, { method, headers, body, signal: AbortSignal.timeout(20_000) });
        } catch (error) {
            log('warn', 'storage.r2_unreachable', { operation: method, kind: errorKind(error) });
            throw new ApiError(503, 'Photo storage is unavailable. Try again.');
        }
    }

    const unexpected = (operation, response) => {
        log('warn', 'storage.r2_failed', { operation, status: response.status });
        return new ApiError(503, 'Photo storage is unavailable. Try again.');
    };

    const objects = {
        async put(key, bytes, contentType) {
            const response = await call('PUT', key, { body: bytes, contentType });
            if (!response.ok) throw unexpected('PUT', response);
        },
        // { size } or null when the object does not exist.
        async head(key) {
            const response = await call('HEAD', key);
            if (response.status === 404) return null;
            if (!response.ok) throw unexpected('HEAD', response);
            return { size: Number(response.headers.get('content-length')) };
        },
        async get(key) {
            const response = await call('GET', key);
            if (response.status === 404) return null;
            if (!response.ok) throw unexpected('GET', response);
            return Buffer.from(await response.arrayBuffer());
        },
        async delete(key) {
            const response = await call('DELETE', key);
            if (!response.ok && response.status !== 404) throw unexpected('DELETE', response);
        }
    };

    return {
        name: 'r2',
        objects,
        keysFor: ({ productId, imageId, hash }) => ({ key: keyOf(productId, imageId, hash, false), thumbKey: keyOf(productId, imageId, hash, true) }),
        // Uploads the full photo and its thumbnail; the ProductImage record keeps only the keys.
        async store({ productId, imageId, encoded }) {
            const { key, thumbKey } = this.keysFor({ productId, imageId, hash: encoded.hash });
            await objects.put(key, encoded.bytes, encoded.mime);
            try {
                await objects.put(thumbKey, encoded.thumb, 'image/webp');
            } catch (error) {
                await objects.delete(key).catch(() => {});
                throw error;
            }
            return { fields: {}, storage: { provider: 'r2', key, thumbKey } };
        },
        async fetch(record, { thumbnail }) {
            const bytes = await objects.get(thumbnail ? record.storage.thumbKey : record.storage.key);
            return bytes && { bytes, mime: 'image/webp' };
        },
        async discard(record) {
            await Promise.all([record.storage.key, record.storage.thumbKey].filter(Boolean).map(key => objects.delete(key)));
        },
        // null when no public base URL is configured (for example after the R2 settings were removed).
        publicUrl: (storage, { thumbnail = false } = {}) => (publicBaseUrl ? `${publicBaseUrl}/${encodePath(thumbnail ? storage.thumbKey : storage.key)}` : null)
    };
}
