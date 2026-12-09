import { Enquiry } from '../../models/enquiry.model.js';
import { defineLifecycle } from '../lifecycle.js';

// Quote status. A quote changes only inside its enquiry's write: a new quote
// supersedes the live one, a decision or expiry moves it with the enquiry, and
// withdrawing or closing the enquiry cancels it.
export const quoteTransitions = Object.freeze({
    sent: Object.freeze(['superseded', 'accepted', 'declined', 'expired', 'canceled']),
    superseded: Object.freeze([]), accepted: Object.freeze([]), declined: Object.freeze([]),
    expired: Object.freeze([]), canceled: Object.freeze([])
});

// The quote change each enquiry change makes to the live (sent) quote.
export const liveQuoteChange = Object.freeze({
    quoted: 'superseded', accepted: 'accepted', declined: 'declined', expired: 'expired', withdrawn: 'canceled', closed: 'canceled'
});

const liveQuote = { arrayFilters: [{ 'live.status': 'sent' }] };

// Enquiry status. The owner quotes (again) or closes until the customer
// accepts; the customer decides on a live quote or withdraws; a sent quote past
// its validity expires lazily (transitionMany). Writes:
//   quoted    ctx.quotes: the full quote list with the new quote last
//   accepted, declined   ctx.decidedAt and ctx.quoteFields on the matched quote ($)
//   expired   the matched overdue quote ($); bulk only
//   withdrawn, closed    every sent quote canceled; closed takes ctx.closedReason
// ctx.match carries the caller's ownership and quote gates.
export const enquiryLifecycle = defineLifecycle({
    name: 'enquiry',
    model: Enquiry,
    transitions: {
        submitted: ['quoted', 'withdrawn', 'closed'],
        quoted: ['quoted', 'accepted', 'declined', 'expired', 'withdrawn', 'closed'],
        expired: ['quoted', 'withdrawn', 'closed'],
        declined: ['quoted', 'withdrawn', 'closed'],
        accepted: [],
        withdrawn: [],
        closed: []
    },
    match: (enquiry, to, ctx) => ({ ...ctx.match }),
    update: (enquiry, status, ctx) => {
        if (status === 'quoted') return { $set: { status, quotes: ctx.quotes } };
        if (status === 'accepted' || status === 'declined') {
            const set = { status, 'quotes.$.status': liveQuoteChange[status], 'quotes.$.decidedAt': ctx.decidedAt };
            for (const [key, value] of Object.entries(ctx.quoteFields ?? {})) set[`quotes.$.${key}`] = value;
            return { $set: set };
        }
        if (status === 'expired') return { $set: { status, 'quotes.$.status': liveQuoteChange.expired } };
        return {
            $set: {
                status, ...(status === 'closed' && { closedReason: ctx.closedReason }),
                'quotes.$[live].status': liveQuoteChange[status]
            }
        };
    },
    writeOptions: (enquiry, to) => ({
        ...(to !== 'withdrawn' && to !== 'expired' && { runValidators: true }),
        ...((to === 'withdrawn' || to === 'closed') && liveQuote)
    })
});

// Marks the overdue sent quote of every matching quoted enquiry as expired.
export function expireOverdueQuotes(filter, now) {
    return enquiryLifecycle.transitionMany({
        ...filter, quotes: { $elemMatch: { status: 'sent', validUntil: { $lte: now } } }
    }, 'expired');
}
