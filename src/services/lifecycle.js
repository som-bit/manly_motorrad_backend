import { recordAudit } from './audit.service.js';

// One lifecycle: a table of allowed status changes, optional guards per target
// status, and a compare-and-set write. Every *.state.js module is built with
// this, so status changes are checked and written the same way everywhere.
//
//   transitions   { from: [to, ...] }; a status with [] is terminal.
//   field         the stored path of the status ('status', 'fulfillment.status').
//   current       doc => the status the table uses (a legacy null can read as a default).
//   stored        doc => the raw stored value the write must still match.
//   guards        { to: (doc, ctx) => boolean }; false means "not now" (returns null).
//   match         (doc, to, ctx) => extra filter fields that must still hold.
//   update        (doc, to, ctx) => the update document for the write.
//   writeOptions  extra findOneAndUpdate options (runValidators, writeConcern).
//   select, read  projection, and a finisher for the query (default .lean()).
//
// transition(doc, to, ctx) throws on a change the table does not allow (a bug in
// the caller), returns null when a guard refuses or a concurrent write won the
// compare-and-set, and otherwise returns the saved document. ctx.anyFrom matches
// every status the table lets reach `to` instead of the one in doc. With
// ctx.actor it records an audit entry for the change.
export function defineLifecycle({
    name, model, field = 'status', current = doc => doc[field], stored = current, transitions,
    guards = {}, match = () => ({}), update, writeOptions = {}, select, read = query => query.lean()
}) {
    const table = Object.freeze(Object.fromEntries(
        Object.entries(transitions).map(([from, to]) => [from, Object.freeze([...to])])));
    const sources = Object.freeze(Object.fromEntries(Object.values(table).flat()
        .map(to => [to, Object.freeze(Object.keys(table).filter(from => table[from].includes(to)))])));

    const canTransition = (from, to) => Object.hasOwn(table, from) && table[from].includes(to);

    function statusFilter(doc, to, anyFrom) {
        if (anyFrom) {
            if (!Object.hasOwn(sources, to)) throw new Error(`${name}: nothing may become ${to}`);
            return { $in: sources[to] };
        }
        const from = current(doc);
        if (!canTransition(from, to)) throw new Error(`${name}: ${from} -> ${to} is not an allowed transition`);
        return stored(doc);
    }

    async function transition(doc, to, ctx = {}) {
        const state = statusFilter(doc, to, ctx.anyFrom);
        if (guards[to] && !guards[to](doc, ctx)) return null;
        let query = model.findOneAndUpdate(
            { ...match(doc, to, ctx), _id: doc._id, [field]: state },
            update(doc, to, ctx),
            { ...writeOptions, new: true, session: ctx.session }
        );
        if (select) query = query.select(select);
        const saved = await read(query);
        if (saved && ctx.actor) {
            await recordAudit(ctx.actor, `${name}.${to}`, { type: name, id: doc._id }, { from: current(doc), to });
        }
        return saved;
    }

    return Object.freeze({ name, field, transitions: table, sources, canTransition, transition });
}
