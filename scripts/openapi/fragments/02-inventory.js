import { arrayOf, binary, cursorParams, isoDate, nullable, object, objectId, op, pathParam, queryParam, ref, slug } from '../helpers.js';

const weaves = ['twill_2x2', 'plain_1x1', 'forged', 'unidirectional', 'other'];
const finishes = ['gloss', 'matte', 'satin', 'other'];
const ownerProduct = object({ product: ref('OwnerProduct') });
const productId = pathParam('productId');
const imageId = pathParam('imageId', { type: 'string', pattern: '^([0-9a-f]{24}|legacy)$' });
const measure = nullable({ type: 'number', minimum: 0, maximum: 100000 });

const fitmentInput = object({
    entries: arrayOf(object({
        modelName: { type: 'string', minLength: 1, maxLength: 100 },
        years: nullable({ ...arrayOf({ type: 'integer', minimum: 1950 }), minItems: 1, maxItems: 60, description: 'null fits every year' }),
        variant: nullable({ type: 'string', maxLength: 100 })
    }, ['modelName']), ),
    notes: nullable({ type: 'string', maxLength: 1000 })
}, ['entries']);
fitmentInput.properties.entries.maxItems = 50;

const specsInput = nullable(object({
    weave: nullable({ type: 'string', enum: weaves }),
    finish: nullable({ type: 'string', enum: finishes }),
    dimensions: nullable(object({ lengthMm: measure, widthMm: measure, heightMm: measure, weightGrams: measure }, [])),
    warranty: nullable(object({ months: { type: 'integer', minimum: 0, maximum: 120 }, terms: nullable({ type: 'string', maxLength: 1000 }) }, ['months']))
}, []));

const category = object({
    id: objectId, name: { type: 'string' }, slug: nullable({ type: 'string' }), description: nullable({ type: 'string' }),
    parentId: nullable(objectId), sortOrder: { type: 'integer' }, productCount: { type: 'integer' }, createdAt: nullable(isoDate), updatedAt: nullable(isoDate)
});
const categoryInput = (required) => object({
    name: { type: 'string', minLength: 1, maxLength: 100 }, description: nullable({ type: 'string', maxLength: 1000 }),
    parentId: nullable({ ...objectId, description: 'Categories nest one level deep.' }), sortOrder: { type: 'integer', minimum: 0, maximum: 10000 }
}, required);
const collectionInput = (required) => object({
    name: { type: 'string', minLength: 1, maxLength: 120 }, description: nullable({ type: 'string', maxLength: 2000 }),
    published: { type: 'boolean' }, featured: { type: 'boolean' }, featuredRank: nullable({ type: 'integer', minimum: 0, maximum: 10000 })
}, required);
const publicCollection = object({
    slug, name: { type: 'string' }, description: nullable({ type: 'string' }), featured: { type: 'boolean' }, productCount: { type: 'integer' }
});

const owner = (summary, extra) => op({ tag: 'Owner', summary, auth: 'owner', ...extra });
const ownerWrite = (summary, extra) => owner(summary, { write: true, ...extra });
const catalog = (summary, extra) => op({ tag: 'Catalogue', summary, ...extra });

export default {
    schemas: {
        ProductSpecs: object({
            weave: nullable({ type: 'string', enum: weaves }), finish: nullable({ type: 'string', enum: finishes }),
            dimensions: nullable(object({ lengthMm: measure, widthMm: measure, heightMm: measure, weightGrams: measure })),
            warranty: nullable(object({ months: { type: 'integer' }, terms: nullable({ type: 'string' }) }))
        }),
        ProductFitment: object({
            status: { type: 'string', enum: ['known', 'unknown'] }, notes: nullable({ type: 'string' }),
            entries: arrayOf(object({ model: slug, modelName: { type: 'string' }, years: nullable(arrayOf({ type: 'integer' })), variant: nullable({ type: 'string' }) }))
        }),
        ProductMedia: object({
            id: { type: 'string', description: 'Gallery photo id, or legacy for the original catalogue photo.' },
            url: { type: 'string' }, alt: { type: 'string' }
        }),
        StockMovement: object({
            id: objectId, delta: { type: 'integer' }, stockAfter: nullable({ type: 'integer' }),
            reason: { type: 'string', enum: ['owner_set', 'order_reserved', 'order_released', 'return_restock'] },
            reference: nullable(object({ type: { type: 'string', enum: ['order', 'return'] }, id: { type: 'string' } })),
            byOwner: { type: 'boolean' }, createdAt: isoDate
        }),
        Category: category,
        OwnerCollection: object({
            id: objectId, slug, name: { type: 'string' }, description: nullable({ type: 'string' }), productIds: arrayOf(objectId),
            published: { type: 'boolean' }, featured: { type: 'boolean' }, featuredRank: nullable({ type: 'integer' }),
            createdAt: isoDate, updatedAt: isoDate
        }),
        PublicCollection: publicCollection,
        OwnerSettings: object({ lowStockThreshold: { type: 'integer', minimum: 0, maximum: 100000, description: 'Store default; a product may override it.' } })
    },
    paths: {
        '/api/owner/products': {
            post: ownerWrite('Create a draft product', {
                description: 'Creates an unpublished draft with a slug derived from the name (409 slug_taken) and an optional unique SKU (409 sku_taken). Add photos, stock and details, then publish.',
                body: object({
                    name: { type: 'string', minLength: 1, maxLength: 120 }, category: { type: 'string', minLength: 1, maxLength: 100 },
                    description: nullable({ type: 'string', maxLength: 2000 }), sku: nullable({ type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$' }),
                    price: nullable({ type: 'number', minimum: 0, description: 'Rupees, at most two decimals' })
                }, ['name', 'category']),
                status: 201, data: ownerProduct, errors: [[409, 'errors[0].code is slug_taken or sku_taken']]
            })
        },
        '/api/owner/products/{productId}/stock-history': {
            get: owner('Stock history', {
                description: 'Newest first. Owner counts, checkout reservations and releases, and return restocks.',
                params: [productId, ...cursorParams(100)],
                data: object({ movements: arrayOf(ref('StockMovement')), nextCursor: nullable({ type: 'string' }) })
            })
        },
        '/api/owner/products/{productId}/images': {
            post: ownerWrite('Add a gallery photo', {
                description: 'multipart/form-data with photo (JPEG, PNG or WebP, at most 4 MiB and 16 megapixels) and alt. At most 10 photos (409 too_many_images). Rate limited.',
                params: [productId],
                multipart: object({ photo: { type: 'string', format: 'binary' }, alt: { type: 'string', minLength: 1, maxLength: 150 } }),
                status: 201, data: ownerProduct,
                errors: [[409, 'errors[0].code is too_many_images, media_changed, not_publishable or product_archived'], 415, 429]
            })
        },
        '/api/owner/products/{productId}/images/order': {
            put: ownerWrite('Reorder gallery photos', {
                description: 'imageIds must list every current photo id exactly once; the first becomes the cover.',
                params: [productId], body: object({ imageIds: arrayOf({ type: 'string' }) }), data: ownerProduct,
                errors: [[409, 'errors[0].code is media_changed or product_archived']]
            })
        },
        '/api/owner/products/{productId}/images/{imageId}': {
            patch: ownerWrite('Caption a gallery photo', {
                params: [productId, imageId], body: object({ alt: { type: 'string', minLength: 1, maxLength: 150 } }), data: ownerProduct,
                errors: [[409, 'errors[0].code is media_changed or product_archived']]
            }),
            delete: ownerWrite('Remove a gallery photo', {
                params: [productId, imageId], data: ownerProduct,
                errors: [[409, 'errors[0].code is media_changed or product_archived']]
            })
        },
        '/api/owner/categories': {
            get: owner('Categories', { description: 'Sorted by sortOrder then name. productCount counts non-archived products.', data: object({ categories: arrayOf(ref('Category')) }) }),
            post: ownerWrite('Create a category', { body: categoryInput(['name']), status: 201, data: object({ category: ref('Category') }), errors: [[409, 'errors[0].code is category_exists']] })
        },
        '/api/owner/categories/{categoryId}': {
            patch: ownerWrite('Update a category', {
                params: [pathParam('categoryId')], body: { ...categoryInput([]), minProperties: 1 }, data: object({ category: ref('Category') }),
                errors: [[409, 'errors[0].code is category_exists']]
            }),
            delete: ownerWrite('Delete an unused category', {
                params: [pathParam('categoryId')], description: 'Refused while any product, archived ones included, or subcategory uses it.',
                errors: [[409, 'errors[0].code is category_in_use']]
            })
        },
        '/api/owner/collections': {
            get: owner('Collections', { data: object({ collections: arrayOf(ref('OwnerCollection')) }) }),
            post: ownerWrite('Create a collection', {
                description: 'Starts unpublished and empty. The slug comes from the name and never changes.',
                body: collectionInput(['name']), status: 201, data: object({ collection: ref('OwnerCollection') }),
                errors: [[409, 'errors[0].code is collection_exists']]
            })
        },
        '/api/owner/collections/{collectionId}': {
            get: owner('Collection', { params: [pathParam('collectionId')], data: object({ collection: ref('OwnerCollection') }) }),
            patch: ownerWrite('Update a collection', {
                params: [pathParam('collectionId')], body: { ...collectionInput([]), minProperties: 1 }, data: object({ collection: ref('OwnerCollection') })
            }),
            delete: ownerWrite('Delete a collection', { params: [pathParam('collectionId')] })
        },
        '/api/owner/collections/{collectionId}/products': {
            put: ownerWrite('Set the products of a collection', {
                description: 'Replaces the ordered list. Every product must exist and not be archived; at most 200.',
                params: [pathParam('collectionId')], body: object({ productIds: { ...arrayOf(objectId), maxItems: 200 } }),
                data: object({ collection: ref('OwnerCollection') })
            })
        },
        '/api/owner/settings': {
            get: owner('Owner store settings', { data: object({ settings: ref('OwnerSettings') }) }),
            patch: ownerWrite('Update owner store settings', {
                body: { ...object({ lowStockThreshold: { type: 'integer', minimum: 0, maximum: 100000 } }, []), minProperties: 1 },
                data: object({ settings: ref('OwnerSettings') })
            })
        },
        '/api/catalog/products/{slug}/images/{imageId}': {
            get: catalog('Gallery photo', {
                description: 'A gallery photo of a published product.',
                params: [pathParam('slug', slug), pathParam('imageId')],
                raw: binary(['image/jpeg', 'image/png', 'image/webp'], 'Photo bytes')
            })
        },
        '/api/catalog/categories': {
            get: catalog('Categories with published products', {
                data: object({ categories: arrayOf(object({
                    id: objectId, name: { type: 'string' }, slug: nullable({ type: 'string' }), description: nullable({ type: 'string' }),
                    parentId: nullable(objectId), productCount: { type: 'integer' }
                })) })
            })
        },
        '/api/catalog/collections': {
            get: catalog('Published collections', {
                params: [queryParam('featured', { type: 'string', enum: ['true'] }, 'Only homepage-featured collections.')],
                data: object({ collections: arrayOf(ref('PublicCollection')) })
            })
        },
        '/api/catalog/collections/{slug}': {
            get: catalog('A published collection', {
                description: 'Its published products, in the owner\'s order.',
                params: [pathParam('slug', slug)],
                data: object({ collection: { allOf: [ref('PublicCollection'), object({ products: arrayOf(ref('CatalogProduct')) })] } })
            })
        }
    },
    patch(spec) {
        const schemas = spec.components.schemas;
        const add = (name, properties, required = true) => {
            Object.assign(schemas[name].properties, properties);
            if (required && schemas[name].required) {
                for (const key of Object.keys(properties)) if (!schemas[name].required.includes(key)) schemas[name].required.push(key);
            }
        };
        add('OwnerProduct', {
            sku: nullable({ type: 'string' }), featured: { type: 'boolean' }, featuredRank: nullable({ type: 'integer' }),
            lowStockThreshold: nullable({ type: 'integer', description: 'null uses the store default' }),
            reservedStock: { type: 'integer', description: 'Units held by unpaid checkouts; stock is already net of them.' },
            onHandStock: { type: 'integer', description: 'stock + reservedStock' },
            fitment: ref('ProductFitment'), specs: nullable({ ...ref('ProductSpecs') }),
            installationNotes: nullable({ type: 'string' }), media: arrayOf(ref('ProductMedia'))
        });
        add('OwnerProductPatch', {
            sku: nullable({ type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$', description: 'Stored uppercase; unique (409 sku_taken).' }),
            fitment: { ...fitmentInput, description: 'Replaces every fitment entry. Do not send together with model.' },
            specs: specsInput, installationNotes: nullable({ type: 'string', maxLength: 2000 }), featured: { type: 'boolean' },
            featuredRank: nullable({ type: 'integer', minimum: 0, maximum: 10000 }),
            lowStockThreshold: nullable({ type: 'integer', minimum: 0, maximum: 100000 })
        }, false);
        add('CatalogProduct', { featured: { type: 'boolean' } }, false);
        const detail = schemas.CatalogDetail.allOf[1];
        Object.assign(detail.properties, { sku: nullable({ type: 'string' }), specs: nullable({ ...ref('ProductSpecs') }) });
        const ownerList = spec.paths['/api/owner/products'].get.parameters;
        for (const [name, schema, description] of [
            ['featured', { type: 'string', enum: ['true', 'false'] }],
            ['lowStock', { type: 'string', enum: ['true', 'false'] }, 'true lists published shelf products at or below their threshold']
        ]) if (!ownerList.some(param => param.name === name)) ownerList.push(queryParam(name, schema, description));
        const catalogList = spec.paths['/api/catalog/products'].get;
        if (!catalogList.parameters.some(param => param.name === 'featured')) {
            catalogList.parameters.push(queryParam('featured', { type: 'string', enum: ['true'] }, 'Only owner-featured products.'));
        }
        const sort = catalogList.parameters.find(param => param.name === 'sort');
        sort.description = 'featured (default) lists owner-featured products first by featuredRank, then the rest by slug.';
    }
};
