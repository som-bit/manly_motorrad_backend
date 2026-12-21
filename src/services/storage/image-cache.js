// A small in-memory cache for hot photos, capped by total bytes and evicting
// the least recently used. Entries also expire, so a photo rewritten by a
// maintenance script is not served stale for long. Only photo bytes are cached;
// whether the product is published is checked on every request.
export function createImageCache({ maxBytes, ttlMs = 10 * 60 * 1000, now = Date.now } = {}) {
    const entries = new Map();
    let total = 0;
    const drop = key => {
        const entry = entries.get(key);
        if (!entry) return;
        total -= entry.size;
        entries.delete(key);
    };
    return {
        get(key) {
            const entry = entries.get(key);
            if (!entry) return null;
            if (entry.expires <= now()) { drop(key); return null; }
            entries.delete(key);
            entries.set(key, entry);
            return entry.value;
        },
        set(key, value, size) {
            if (!maxBytes || size > maxBytes / 4) return;
            drop(key);
            entries.set(key, { value, size, expires: now() + ttlMs });
            total += size;
            for (const oldest of entries.keys()) {
                if (total <= maxBytes) break;
                drop(oldest);
            }
        },
        // Drops every cached variant of one photo (ids are prefixes of keys).
        forget(prefix) {
            for (const key of [...entries.keys()]) if (key.startsWith(prefix)) drop(key);
        },
        clear() { entries.clear(); total = 0; },
        get bytes() { return total; },
        get size() { return entries.size; }
    };
}
