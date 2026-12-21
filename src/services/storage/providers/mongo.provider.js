const asBuffer = value => (value == null ? null : Buffer.isBuffer(value) ? value : Buffer.from(value.buffer));

// Photos kept inside the ProductImage document (the original storage). Nothing
// is stored outside it, so there is nothing to discard and no public URL.
export const mongoStorage = {
    name: 'mongo',
    async store({ encoded }) {
        return { fields: { bytes: encoded.bytes, thumb: encoded.thumb }, storage: undefined };
    },
    // record holds whichever of bytes/thumb the caller selected.
    async fetch(record, { thumbnail }) {
        const bytes = asBuffer(thumbnail && record.thumb ? record.thumb : record.bytes);
        if (!bytes) return null;
        return { bytes, mime: thumbnail && record.thumb ? 'image/webp' : record.mime };
    },
    async discard() {},
    publicUrl: () => null
};
