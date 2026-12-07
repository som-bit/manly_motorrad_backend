import { settledStageStates } from '../models/custom-order.model.js';
import { customerContact } from './enquiry-projections.js';
import { addressFields } from './order-projections.js';

const iso = date => date?.toISOString() ?? null;
// creating and awaiting_payment are internal steps of an unpaid stage.
const stageStatus = { not_required: 'not_required', unpaid: 'unpaid', creating: 'unpaid', awaiting_payment: 'unpaid', processing: 'processing', paid: 'paid' };

function stageView(stage) {
    return { amountPaise: stage.amountPaise, status: stageStatus[stage.state], paidAt: iso(stage.paidAt) };
}

function shipmentView(shipment) {
    if (!shipment?.shippedAt) return null;
    return {
        carrier: shipment.carrier, trackingNumber: shipment.trackingNumber,
        shippedAt: iso(shipment.shippedAt), deliveredAt: iso(shipment.deliveredAt)
    };
}

function cancellationView(cancellation) {
    if (!cancellation) return null;
    return {
        reason: cancellation.reason, canceledBy: cancellation.canceledBy,
        canceledAt: iso(cancellation.canceledAt), refundDuePaise: cancellation.refundDuePaise
    };
}

const timelineView = history => (history ?? []).map(entry => ({ status: entry.status, at: iso(entry.at) }));

const balanceDuePaise = order => settledStageStates.includes(order.payments.balance.state) ? 0 : order.payments.balance.amountPaise;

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
        shipment: shipmentView(order.shipment), timeline: timelineView(order.statusHistory),
        cancellation: cancellationView(order.cancellation),
        createdAt: iso(order.createdAt), updatedAt: iso(order.updatedAt)
    };
}

// The owner's views expect order.user populated with the customer's contact.
export function ownerCustomOrderSummary(order) {
    return {
        id: String(order._id), status: order.status, customer: customerContact(order.user, false),
        bike: { modelName: order.bike.modelName, year: order.bike.year }, part: order.part, pricePaise: order.pricePaise,
        balanceDuePaise: balanceDuePaise(order),
        payments: { advance: stageView(order.payments.advance), balance: stageView(order.payments.balance) },
        reconciliationRequired: Boolean(order.reconciliationRequiredAt),
        createdAt: iso(order.createdAt), updatedAt: iso(order.updatedAt)
    };
}

export function ownerCustomOrder(order) {
    return {
        ...customerCustomOrder(order), customer: customerContact(order.user, true),
        balanceDuePaise: balanceDuePaise(order), reconciliationRequired: Boolean(order.reconciliationRequiredAt),
        notes: (order.ownerNotes ?? []).map(note => ({ id: String(note._id), text: note.text, createdAt: iso(note.createdAt) }))
    };
}
