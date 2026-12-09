// Lowercase, accent-free, hyphen-separated key for URLs and filters.
export function keyFor(value) {
    return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
