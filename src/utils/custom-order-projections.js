import { addressFields } from './order-projections.js';

const iso = date => date?.toISOString() ?? null;
// creating and awaiting_payment are internal steps of an unpaid stage.
const stageStatus = { not_required: 'not_required', unpaid: 'unpaid', creating: 'unpaid', awaiting_payment: 'unpaid', processing: 'processing', paid: 'paid' };

function stageView(stage) {
    return { amountPaise: stage.amountPaise, status: stageStatus[stage.state], paidAt: iso(stage.paidAt) };
}

export function deliveryAddressView(address) {
    if (!address || typeof address !== 'object') return null;
    return Object.fromEntries(Object.entries(addressFields).map(([key, name]) =>
        [key, typeof address[name] === 'string' && address[name].trim() ? address[name] : null]));
}

export function customerCustomOrder(order) {
    return {
        id: String(order._id), enquiryId: String(order.enquiry), quoteId: String(order.quote), status: order.status,
        bike: { modelName: order.bike.modelName, year: order.bike.year }, part: order.part,
        finish: order.finish, finishNote: order.finishNote ?? null, specs: order.specs,
        currency: 'INR', shippingIncluded: true, pricePaise: order.pricePaise,
        leadTime: { minDays: order.leadTime.minDays, maxDays: order.leadTime.maxDays },
        paymentTerms: order.paymentTerms ?? null, deliveryAddress: deliveryAddressView(order.deliveryAddress),
        payments: { advance: stageView(order.payments.advance), balance: stageView(order.payments.balance) },
        createdAt: iso(order.createdAt), updatedAt: iso(order.updatedAt)
    };
}
