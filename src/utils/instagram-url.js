export const instagramUrlError = 'Use an HTTPS Instagram post or reel link';

export function canonicalInstagramUrl(value) {
    // Match the original authority and path so URL parsing cannot normalize unsupported input.
    const match = /^https:\/\/(?:www\.)?instagram\.com(\/[^?#]*)(?:[?#].*)?$/i.exec(value);
    if (!match || /[\s\\\p{Cc}]/u.test(value)) return null;
    const path = /^\/(p|reel)\/([A-Za-z0-9_-]+)\/?$/.exec(match[1]);
    if (!path) return null;
    return `https://www.instagram.com/${path[1]}/${path[2]}/`;
}
