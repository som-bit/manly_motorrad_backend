const summaryFields = 'status currency subtotalPaise discountPaise coupon.code shippingPaise totalPaise createdAt items.name items.slug items.quantity items.unitPricePaise';
export const customerOrderFields = summaryFields + ' fulfillment';
export const ownerOrderFields = customerOrderFields + ' reconciliationRequiredAt deliveryAddress.recipientName deliveryAddress.cityOrDistrict';
export const ownerOrderDetailFields = customerOrderFields + ' reconciliationRequiredAt deliveryAddress';
export const recentOrderFields = 'status fulfillment.status totalPaise items.quantity createdAt deliveryAddress.recipientName deliveryAddress.cityOrDistrict';

export function summarizeOrder(order) {
    return {
        id: String(order._id), status: order.status, currency: order.currency,
        subtotalPaise: order.subtotalPaise, discountPaise: order.discountPaise ?? 0, couponCode: order.coupon?.code ?? null,
        shippingPaise: order.shippingPaise, totalPaise: order.totalPaise,
        createdAt: order.createdAt.toISOString(),
        items: order.items.map(({ name, slug, quantity, unitPricePaise }) => ({ name, slug, quantity, unitPricePaise }))
    };
}

export function fulfillmentSummary(order, owner = false) {
    const stored = order.fulfillment;
    const status = stored?.status ?? 'unfulfilled';
    const showTracking = owner || (order.status === 'paid' && (status === 'shipped' || status === 'delivered'));
    return {
        status,
        carrier: showTracking ? stored?.carrier ?? null : null,
        trackingNumber: showTracking ? stored?.trackingNumber ?? null : null,
        updatedAt: stored?.updatedAt?.toISOString() ?? null
    };
}

export function summarizeCustomerOrder(order) {
    return { ...summarizeOrder(order), fulfillment: fulfillmentSummary(order) };
}

export const addressFields = {
    fullName: 'recipientName', phone: 'phone', line1: 'addressLine1', line2: 'addressLine2',
    locality: 'locality', landmark: 'landmark', city: 'cityOrDistrict', state: 'stateOrUnionTerritory',
    pincode: 'pincode', country: 'country'
};

function snapshotText(address, field) {
    const value = address?.[field];
    return typeof value === 'string' && value.trim() ? value : null;
}

function orderDestination(order) {
    return {
        customerName: snapshotText(order.deliveryAddress, 'recipientName'),
        city: snapshotText(order.deliveryAddress, 'cityOrDistrict')
    };
}

export function summarizeOwnerOrder(order) {
    return {
        ...summarizeOrder(order), fulfillment: fulfillmentSummary(order, true), ...orderDestination(order),
        reconciliationRequired: Boolean(order.reconciliationRequiredAt),
        reconciliationRequiredAt: order.reconciliationRequiredAt?.toISOString() ?? null
    };
}

export function ownerOrderDetail(order) {
    const address = order.deliveryAddress;
    const shippingAddress = address && typeof address === 'object' && !Array.isArray(address)
        ? Object.fromEntries(Object.entries(addressFields).map(([key, field]) => [key, snapshotText(address, field)]))
        : null;
    return { ...summarizeOwnerOrder(order), shippingAddress };
}

export function summarizeRecentOrder(order) {
    const itemCount = order.items.reduce((sum, { quantity }) =>
        Number.isSafeInteger(quantity) && quantity > 0 ? Math.min(Number.MAX_SAFE_INTEGER, sum + quantity) : sum, 0);
    return {
        id: String(order._id), status: order.status, fulfillmentStatus: order.fulfillment?.status ?? 'unfulfilled',
        totalPaise: order.totalPaise, itemCount, ...orderDestination(order), createdAt: order.createdAt.toISOString()
    };
}
