const requestId = { 'X-Request-Id': { schema: { type: 'string', format: 'uuid' } } };
const parameters = [
    { name: 'v', in: 'query', required: false, schema: { type: 'string', pattern: '^[a-f0-9]{16}$' },
        description: 'Photo version from the product media url. When it matches the stored photo the response is cached for a year (immutable); otherwise it must revalidate.' },
    { name: 'w', in: 'query', required: false, schema: { type: 'integer', enum: [600] },
        description: 'Set 600 for the 600 px wide WebP thumbnail used by catalogue grids. Photos not yet re-encoded return the full image.' }
];
const headers = {
    ...requestId,
    ETag: { schema: { type: 'string' }, description: 'Strong validator. Send it back as If-None-Match for a 304.' },
    'Cache-Control': { schema: { type: 'string' }, description: 'public, max-age=31536000, immutable for the current ?v= version; public, no-cache otherwise.' }
};

export default {
    patch(spec) {
        for (const path of ['/api/catalog/products/{slug}/image', '/api/catalog/products/{slug}/images/{imageId}']) {
            const get = spec.paths[path].get;
            for (const parameter of parameters) {
                if (!get.parameters.some(existing => existing.name === parameter.name)) get.parameters.push(parameter);
            }
            get.description = 'Photos are re-encoded as WebP at upload (at most 1600 px wide). Use the url from the product media as given, including ?v=, and add &w=600 or the thumbnailUrl for grids. Supports If-None-Match (304).';
            get.responses['200'].headers = headers;
            get.responses['304'] = { description: 'Not modified', headers };
            get.responses['200'].headers['Server-Timing'] = { schema: { type: 'string' }, description: 'db;dur=<ms>, cache;desc="hit|miss": database time and whether the in-memory cache answered.' };
            if (path.endsWith('{imageId}')) {
                get.responses['302'] = { description: 'The photo lives on the CDN (object storage); follow Location. Cache-Control: public, max-age=60.',
                    headers: { ...requestId, Location: { schema: { type: 'string', format: 'uri' } } } };
            }
        }
        const media = spec.components.schemas.CatalogProduct.properties.media.items.properties;
        media.url.description = 'Photo URL; use it as is. Either an API path versioned with ?v=<hash> (photo kept in MongoDB) or an absolute CDN URL (photo in object storage, immutable). Allow the CDN host in the storefront image settings.';
        media.thumbnailUrl = { type: 'string', nullable: true, description: 'The same photo as a 600 px WebP thumbnail (an API path with &w=600, or an absolute CDN URL), or null for photos not yet re-encoded.' };
    }
};
