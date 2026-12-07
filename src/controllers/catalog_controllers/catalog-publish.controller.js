import multer from 'multer';
import sharp from 'sharp';
import { Product } from '../../models/product.models.js';
import { Categories } from '../../models/categories.model.js';
import { ApiError } from '../../utils/api_error.js';
import { ApiResponse } from '../../utils/api_response.js';
import { asyncHandler } from '../../utils/async_handler.js';
import { canonicalInstagramUrl, instagramUrlError } from '../../utils/instagram-url.js';
import { log } from '../../utils/logger.js';

const publishFields = ['name', 'category', 'description', 'model', 'availability', 'stock', 'price', 'minDays', 'maxDays', 'alt',
    'instagramUrl', 'instagramCredit', 'instagramEmbedEnabled'];
const upload = multer({ storage: multer.memoryStorage(), limits: {
    fileSize: 4 * 1024 * 1024, files: 1, fields: publishFields.length, fieldSize: 4096
} }).single('photo');

export function readCatalogueUpload(req, res, next) {
    if (!req.is('multipart/form-data')) return next(new ApiError(415, 'Use multipart/form-data'));
    upload(req, res, error => {
        if (!error) return next();
        const code = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        next(new ApiError(code, code === 413 ? 'Photo must be 4 MiB or smaller' : 'Invalid product upload'));
    });
}

// Two simultaneous writes may introduce the same new category.
export async function findOrCreateCategory(name) {
    try {
        return await Categories.findOneAndUpdate({ name },
            { $setOnInsert: { name } }, { upsert: true, new: true, runValidators: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        const category = await Categories.findOne({ name });
        if (!category) throw error;
        return category;
    }
}

function fieldError(field, message) {
    throw new ApiError(400, 'Invalid product', [{ field, message }]);
}

function label(body, key, max, required = false) {
    const raw = body[key];
    const value = raw === undefined ? '' : raw;
    if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
        fieldError(key, `Use ${required ? '1 to' : 'up to'} ${max} characters`);
    }
    return value.trim();
}

function instagramFields(body) {
    const value = label(body, 'instagramUrl', 2048);
    const instagramUrl = value ? canonicalInstagramUrl(value) : null;
    if (value && !instagramUrl) fieldError('instagramUrl', instagramUrlError);
    const instagramCredit = label(body, 'instagramCredit', 80) || null;
    const embed = body.instagramEmbedEnabled;
    if (embed !== undefined && embed !== 'true' && embed !== 'false') {
        fieldError('instagramEmbedEnabled', 'Use true or false');
    }
    const instagramEmbedEnabled = embed === 'true';
    if (!instagramUrl) {
        if (instagramCredit) fieldError('instagramCredit', 'Instagram credit requires an Instagram URL');
        if (instagramEmbedEnabled) fieldError('instagramEmbedEnabled', 'Enabling an Instagram embed requires an Instagram URL');
    }
    return { instagramUrl, instagramCredit, instagramEmbedEnabled };
}

function whole(body, key, max) {
    const value = label(body, key, 10);
    if (!value) return null;
    if (!/^\d+$/.test(value) || Number(value) > max) fieldError(key, `Use a whole number from 0 to ${max}`);
    return Number(value);
}

export function keyFor(value) {
    return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

async function imageType(bytes) {
    if (!bytes?.length) fieldError('photo', 'Upload a JPEG, PNG, or WebP photo');
    try {
        // Decode the pixels as well as the header: MIME labels and signatures alone
        // accept corrupt/truncated files. Bound decoded size independently of bytes.
        const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 16000000 });
        const metadata = await image.metadata();
        const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[metadata.format];
        if (!mime || (metadata.pages ?? 1) !== 1) throw new Error('Unsupported photo');
        await image.stats();
        return mime;
    } catch {
        fieldError('photo', 'Upload a valid JPEG, PNG, or WebP photo, up to 16 megapixels');
    }
}

export const publishCatalogueProduct = asyncHandler(async (req, res) => {
    const body = req.body;
    for (const key of Object.keys(body)) {
        if (!publishFields.includes(key)) {
            fieldError(key, 'Unsupported field');
        }
    }
    const name = label(body, 'name', 120, true);
    const slug = keyFor(name);
    if (!slug) fieldError('name', 'Include letters or numbers for the product link');
    const categoryName = label(body, 'category', 100, true);
    const description = label(body, 'description', 2000);
    const modelName = label(body, 'model', 100);
    const model = keyFor(modelName);
    if (modelName && !model) fieldError('model', 'Include letters or numbers in the model name');
    const availability = label(body, 'availability', 30, true);
    if (!['in_stock', 'out_of_stock', 'made_to_order', 'coming_soon'].includes(availability)) {
        fieldError('availability', 'Select an availability option');
    }
    const stock = whole(body, 'stock', 100000) ?? 0;
    if (availability === 'in_stock' && stock === 0) fieldError('stock', 'Enter at least one item in stock');
    const amount = label(body, 'price', 14);
    if (amount && !/^\d{1,10}(?:\.\d{1,2})?$/.test(amount)) fieldError('price', 'Enter a price in rupees');
    const minDays = whole(body, 'minDays', 365);
    const maxDays = whole(body, 'maxDays', 365);
    if ((minDays === null) !== (maxDays === null) || (minDays !== null && minDays > maxDays)) {
        fieldError('minDays', 'Enter both lead times, with the minimum no greater than the maximum');
    }
    const alt = label(body, 'alt', 150) || name;
    const instagram = instagramFields(body);
    const bytes = req.file?.buffer;
    const mime = await imageType(bytes);
    if (await Product.exists({ slug })) throw new ApiError(409, 'A product with that name already exists');
    const category = await findOrCreateCategory(categoryName);
    try {
        await Product.create({
            name, slug, description, category: category._id, price: Number(amount), stock, availability: availability === 'in_stock',
            publicationState: 'published',
            publicCatalog: {
                name, category: category._id, description: description || null, availability, ...instagram,
                price: amount ? { amount: Number(amount), currency: 'INR' } : null,
                fitment: { status: model ? 'known' : 'unknown', entries: model ? [{ model, modelName }] : [] },
                leadTime: minDays === null ? null : { minDays, maxDays },
                media: [{ url: `/api/catalog/products/${slug}/image`, alt, credit: { name: 'Manly Motorrad' } }]
            },
            catalogueImage: { bytes, mime }
        });
    } catch (error) {
        if (error.code === 11000) throw new ApiError(409, 'A product with that name already exists');
        throw error;
    }
    log('info', 'catalog.product_published');
    res.status(201).json(new ApiResponse(201, { slug }, 'Product published'));
});

export const getCatalogueImage = asyncHandler(async (req, res) => {
    const product = await Product.findOne({ slug: req.params.slug, publicationState: 'published' })
        .select('slug +catalogueImage');
    const image = product?.catalogueImage;
    if (!image?.bytes) throw new ApiError(404, 'Photo not found');
    res.set('Content-Type', image.mime).set('X-Content-Type-Options', 'nosniff')
        .set('Cache-Control', 'no-store').send(image.bytes);
});
