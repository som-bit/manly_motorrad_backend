import { thumbImageWidth } from '../../utils/image-upload.js';
import { invalid, queryKeys } from '../../utils/request-validation.js';

const versionPattern = /^[a-f0-9]{16}$/;

// Reads ?v= and ?w=. Only the one thumbnail width is offered.
export function imageQuery(query) {
    const { v, w } = queryKeys(query, ['v', 'w']);
    if (v !== undefined && !versionPattern.test(v)) invalid('v', 'Must be a photo version');
    if (w !== undefined && w !== String(thumbImageWidth)) invalid('w', `Use ${thumbImageWidth} for the thumbnail`);
    return { version: v, thumbnail: w !== undefined };
}

// Sends a stored photo with a strong ETag (Express answers 304 on a match).
// The photo is immutable for its hash, so the browser and any CDN may keep it
// for a year when the URL names the current hash; any other URL revalidates.
// Photos kept on a CDN are redirected there. Server-Timing reports the database
// time and whether the in-memory cache answered, so slow photos can be measured.
export function sendImage(req, res, result, { version, thumbnail }) {
    const { image, redirectUrl, timing } = result;
    res.set('Server-Timing', `db;dur=${timing.dbMs.toFixed(1)}, cache;desc="${timing.cache}"`);
    if (redirectUrl) {
        res.set('Cache-Control', 'public, max-age=60');
        return res.redirect(302, redirectUrl);
    }
    const useThumb = thumbnail && image.thumb;
    const body = useThumb ? image.thumb : image.bytes;
    const current = version === image.hash;
    res.set({
        'Content-Type': useThumb ? 'image/webp' : image.mime,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': current ? 'public, max-age=31536000, immutable' : 'public, no-cache',
        ETag: `"${image.hash}${useThumb ? `-${thumbImageWidth}` : ''}"`
    });
    res.send(body);
}
