import { Product } from '../../models/product.models.js';
import { ApiError } from '../../utils/api_error.js';
import { encodeProductImage } from '../../utils/image-upload.js';
import { storedImage } from './product-media.service.js';
import { findOrCreateCategory } from './category.service.js';

const duplicate = () => new ApiError(409, 'A product with that name already exists');

// Quick publish from the owner's upload form. fields are validated by the
// controller: { name, slug, categoryName, description, model, modelName,
// availability, stock, amount (rupee string or ''), minDays, maxDays, alt,
// instagram: { instagramUrl, instagramCredit, instagramEmbedEnabled }, image: { bytes, mime } }.
export async function createPublishedProduct(fields) {
    const { name, slug, description, model, modelName, availability, stock, amount, minDays, maxDays, alt, instagram, image } = fields;
    if (await Product.exists({ slug })) throw duplicate();
    const category = await findOrCreateCategory(fields.categoryName);
    const encoded = await encodeProductImage(image.bytes);
    try {
        await Product.create({
            name, slug, description, category: category._id, price: Number(amount), stock, availability: availability === 'in_stock',
            publicationState: 'published',
            publicCatalog: {
                name, category: category._id, description: description || null, availability, ...instagram,
                price: amount ? { amount: Number(amount), currency: 'INR' } : null,
                fitment: { status: model ? 'known' : 'unknown', entries: model ? [{ model, modelName }] : [] },
                leadTime: minDays === null ? null : { minDays, maxDays },
                media: [{ version: encoded.hash, url: `/api/catalog/products/${slug}/image`, alt, credit: { name: 'Manly Motorrad' } }]
            },
            catalogueImage: encoded
        });
    } catch (error) {
        if (error.code === 11000) throw duplicate();
        throw error;
    }
}

// The uploaded photo of a published product: { bytes, mime }, or null.
export async function publishedCatalogueImage(slug) {
    const product = await Product.findOne({ slug, publicationState: 'published' }).select('slug +catalogueImage').lean();
    return product?.catalogueImage?.bytes ? storedImage(product.catalogueImage) : null;
}
