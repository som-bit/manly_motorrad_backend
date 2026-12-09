import { CustomOrder, paymentStages, settledStageStates } from '../../models/custom-order.model.js';
import { User } from '../../models/user.model.js';
import { defineLifecycle } from '../lifecycle.js';

const durable = { writeConcern: { w: 'majority' } };
const withCustomerDetail = query => query.populate({ path: 'user', model: User, select: 'fullname email phone' }).lean();
const revision = order => ({ revision: order.revision ?? null });
const historyPush = (status, at) => ({ statusHistory: { status, at } });

// Order status. awaiting_advance -> accepted happens only in the advance
// stage's capture write (below); the owner moves the order on one step at a
// time; anything not yet shipped may be canceled. Every change is a
// compare-and-set on revision (a legacy order without one matches as null).
//
// ctx.set holds the fields that travel with the change (shipment,
// cancellation), ctx.at the history timestamp, ctx.match the gates the
// caller checked and the write must still see.
export const customOrderLifecycle = defineLifecycle({
    name: 'custom_order',
    model: CustomOrder,
    transitions: {
        awaiting_advance: ['accepted', 'canceled'],
        accepted: ['in_production', 'canceled'],
        in_production: ['quality_check', 'canceled'],
        quality_check: ['ready_for_dispatch', 'canceled'],
        ready_for_dispatch: ['shipped', 'canceled'],
        shipped: ['delivered'],
        delivered: [],
        canceled: []
    },
    match: (order, to, ctx) => ({ ...revision(order), ...ctx.match }),
    update: (order, status, { set = {}, at }) => ({
        $set: { status, ...set }, $push: historyPush(status, at), $inc: { revision: 1 }
    }),
    writeOptions: { runValidators: true },
    read: withCustomerDetail
});

// Gates for an owner production step: the advance is paid, and the balance is
// settled before shipping.
export function productionGates(to) {
    return {
        'payments.advance.state': 'paid',
        ...(to === 'shipped' && { 'payments.balance.state': { $in: settledStageStates } })
    };
}

// Payment stage (advance or balance). unpaid -> creating (provider order
// claimed) -> awaiting_payment (linked) -> processing (authorized) -> paid
// (captured). A lost create resets creating -> unpaid; a confirmed failure
// returns processing -> awaiting_payment. Captures and authorizations match
// every state that may reach the target (ctx.anyFrom), so a stale read still
// applies once. A captured advance also accepts the order.
//
// ctx.set holds the stage fields that travel with the change (provider ids,
// timestamps), ctx.match any extra gate (the creation timestamp, the payment id).
function stageLifecycle(stage) {
    const state = `payments.${stage}.state`;
    const acceptsOrder = to => stage === 'advance' && to === 'paid';
    return defineLifecycle({
        name: `custom_order_${stage}`,
        model: CustomOrder,
        field: state,
        current: order => order.payments[stage].state,
        transitions: {
            unpaid: ['creating'],
            creating: ['awaiting_payment', 'unpaid'],
            awaiting_payment: ['processing', 'paid'],
            processing: ['paid', 'awaiting_payment'],
            paid: [],
            not_required: []
        },
        match: (order, to, ctx) => {
            const status = acceptsOrder(to) ? 'awaiting_advance'
                : ['creating', 'processing', 'paid'].includes(to) ? { $ne: 'canceled' } : undefined;
            return { ...(status && { status }), ...ctx.match };
        },
        update: (order, to, { set = {}, at }) => {
            const fields = Object.fromEntries(Object.entries(set).map(([key, value]) => [`payments.${stage}.${key}`, value]));
            if (!acceptsOrder(to)) return { $set: { [state]: to, ...fields } };
            return {
                $set: { [state]: to, ...fields, status: 'accepted' },
                $push: historyPush('accepted', at), $inc: { revision: 1 }
            };
        },
        // A transaction carries its own write concern; a lone write asks for majority.
        writeOptions: (order, to, ctx) => (ctx.session ? {} : durable)
    });
}

export const stageLifecycles = Object.freeze(Object.fromEntries(paymentStages.map(stage => [stage, stageLifecycle(stage)])));
