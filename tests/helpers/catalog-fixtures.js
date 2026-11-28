import { Product } from '../../src/models/product.models.js';
import { Categories } from '../../src/models/categories.model.js';

// Synthetic test data, never a source of real product claims.
export async function seedCatalogFixtures() {
    const category = await Categories.create({ name: 'Side panels' });
    const otherCategory = await Categories.create({ name: 'Other parts' });
    const base = {
        name: 'Internal product name', category: category._id, price: 999, stock: 0,
        availability: false, images: ['https://example.invalid/private.jpg']
    };
    const publicCatalog = {
        name: 'Carbon cafe racer side panels', category: category._id,
        description: 'Synthetic demo part; confirm real specifications with the owner.',
        fitment: {
            status: 'known',
            entries: [
                { model: 'demo-model', modelName: 'Demo model', years: null, variant: null },
                { model: 'demo-model', modelName: 'Demo model', years: [2020], variant: 'Demo variant' }
            ],
            notes: 'Synthetic fitment only; unknown years and variants are not universal compatibility.'
        },
        installationNotes: 'Synthetic installation note.',
        media: [{ url: 'https://example.invalid/demo.jpg', alt: 'Synthetic demo image', credit: { name: 'Demo contributor', url: 'https://example.invalid/credit' } }],
        availability: 'made_to_order', price: { amount: 100, currency: 'INR' },
        leadTime: { minDays: 7, maxDays: 14, note: 'Synthetic estimate.' }
    };
    const demo = await Product.create({ ...base, slug: 'carbon-cafe-racer-side-panels', publicationState: 'published', publicCatalog });
    await Product.create({ ...base, slug: 'unknown-details', publicationState: 'published', publicCatalog: { name: 'Unknown details', category: otherCategory._id } });
    for (const state of ['draft', 'unpublished', 'archived']) {
        await Product.create({ ...base, slug: `${state}-part`, publicationState: state, publicCatalog: { ...publicCatalog, fitment: { entries: [{ model: 'private-model', modelName: 'Private model' }] } } });
    }
    // Bypass defaults to exercise historical records without a publication decision.
    await Product.collection.insertOne({ ...base, slug: 'legacy-part', publicCatalog, manufacturingCost: 42, internalNotes: 'PRIVATE_SENTINEL' });
    await Product.collection.updateOne({ _id: demo._id }, { $set: { manufacturingCost: 42, internalNotes: 'PRIVATE_SENTINEL', 'publicCatalog.internalNotes': 'PRIVATE_SENTINEL' } });
    return { category, otherCategory, demo };
}
