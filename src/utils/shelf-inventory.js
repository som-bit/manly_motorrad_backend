const shelfAvailability = ['in_stock', 'out_of_stock'];

export const lowStockFilter = {
    publicationState: 'published',
    'publicCatalog.availability': { $in: shelfAvailability },
    stock: { $gte: 0, $lte: 5 }
};

export const stockProductFields = 'slug name stock publicCatalog.name publicCatalog.availability publicCatalog.price';

export function inrPricePaise(price) {
    if (price?.currency !== 'INR' || typeof price.amount !== 'number' || price.amount < 0) return null;
    const paise = Math.round(price.amount * 100);
    return Number.isSafeInteger(paise) ? paise : null;
}

export function stockProduct(product) {
    return {
        id: String(product._id), slug: product.slug ?? null,
        name: product.publicCatalog?.name ?? product.name, stock: product.stock,
        availability: product.publicCatalog?.availability ?? null,
        pricePaise: inrPricePaise(product.publicCatalog?.price)
    };
}

// A single pipeline update uses the same pre-write state for stock, sellout,
// and reopening. The caller supplies the stock expression and write guard.
export function shelfStockUpdate(nextStock, resumeSales = false) {
    const availability = '$publicCatalog.availability';
    const outOfStock = { $eq: [availability, 'out_of_stock'] };
    const marked = { $eq: ['$automaticSellout', true] };
    const sellout = { $and: [{ $eq: [availability, 'in_stock'] }, { $eq: [nextStock, 0] }] };
    const reopen = { $and: [outOfStock, resumeSales ? true : marked, { $gt: [nextStock, 0] }] };
    return [{ $set: {
        stock: nextStock,
        publicCatalog: { $switch: {
            branches: [
                { case: sellout, then: { $mergeObjects: ['$publicCatalog', { availability: 'out_of_stock' }] } },
                { case: reopen, then: { $mergeObjects: ['$publicCatalog', { availability: 'in_stock' }] } }
            ],
            default: '$publicCatalog'
        } },
        automaticSellout: {
            $cond: [{ $or: [sellout, { $and: [outOfStock, marked, { $not: [reopen] }] }] }, true, '$$REMOVE']
        }
    } }];
}
