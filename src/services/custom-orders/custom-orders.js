import { CustomOrder } from '../../models/custom-order.model.js';
import { log } from '../../utils/logger.js';

// Creates the order for an accepted quote, once per enquiry. Retrying an
// accept repairs an acceptance whose order was never written.
export async function ensureCustomOrder(enquiry, address) {
    const existing = await CustomOrder.findOne({ enquiry: enquiry._id }).lean();
    if (existing) return existing;
    const quote = enquiry.quotes.find(entry => entry.status === 'accepted');
    const { _id: addressId, ...deliveryAddress } = address;
    try {
        const order = await CustomOrder.create({
            user: enquiry.user, enquiry: enquiry._id, quote: quote._id,
            bike: { modelName: enquiry.bike.modelName, year: enquiry.bike.year }, part: enquiry.part,
            finish: enquiry.finish, finishNote: enquiry.finishNote ?? null, specs: quote.specs,
            pricePaise: quote.pricePaise, leadTime: quote.leadTime, paymentTerms: quote.paymentTerms ?? null,
            deliveryAddress, statusHistory: [{ status: 'awaiting_advance', at: new Date() }],
            payments: {
                advance: { amountPaise: quote.advancePaise, state: 'unpaid' },
                balance: { amountPaise: quote.balancePaise, state: quote.balancePaise ? 'unpaid' : 'not_required' }
            }
        });
        log('info', 'custom_order.created', { balanceDue: quote.balancePaise > 0 });
        return order.toObject();
    } catch (error) {
        if (error?.code !== 11000) throw error;
        return CustomOrder.findOne({ enquiry: enquiry._id }).lean();
    }
}
