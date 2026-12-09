import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { canonicalInstagramUrl, instagramUrlError } from '../utils/instagram-url.js';
import { log } from '../utils/logger.js';
import { body, invalid, text } from '../utils/request-validation.js';

const endpoint = 'https://graph.facebook.com/v27.0/instagram_oembed';
const timeoutMs = 2500;
const maxResponseBytes = 64 * 1024;
const cacheTtlMs = 5 * 60 * 1000;
const maxCacheEntries = 256;
const embeddableUntil = new Map();

async function readEmbedResponse(response) {
    if (!response.body || Number(response.headers.get('content-length')) > maxResponseBytes) return null;

    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxResponseBytes) return null;
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

async function isEmbeddable(instagramUrl) {
    if (embeddableUntil.get(instagramUrl) > Date.now()) return true;
    embeddableUntil.delete(instagramUrl);

    const url = new URL(endpoint);
    url.searchParams.set('url', instagramUrl);
    url.searchParams.set('omitscript', 'true');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, {
            headers: { Accept: 'application/json' },
            redirect: 'error',
            signal: controller.signal
        });
        if (!response.ok) {
            log('debug', 'instagram.preview_unavailable', { providerStatus: response.status });
            return false;
        }
        const embed = await readEmbedResponse(response);
        if (embed?.error || typeof embed?.html !== 'string' || !embed.html.trim()) {
            log('debug', 'instagram.preview_unavailable', { reason: 'invalid_response' });
            return false;
        }

        if (embeddableUntil.size >= maxCacheEntries) embeddableUntil.delete(embeddableUntil.keys().next().value);
        embeddableUntil.set(instagramUrl, Date.now() + cacheTtlMs);
        return true;
    } catch {
        log('debug', 'instagram.preview_unavailable', { reason: controller.signal.aborted ? 'timeout' : 'provider_error' });
        return false;
    } finally {
        clearTimeout(timer);
        controller.abort();
    }
}

export const previewInstagram = asyncHandler(async (req, res) => {
    const input = body(req, ['instagramUrl']);
    const instagramUrl = canonicalInstagramUrl(text(input.instagramUrl, 'instagramUrl', 2048));
    if (!instagramUrl) invalid('instagramUrl', instagramUrlError);

    const status = (await isEmbeddable(instagramUrl)) ? 'embeddable' : 'link_only';
    res.json(new ApiResponse(200, { instagramUrl, status }, 'Instagram preview checked'));
});
