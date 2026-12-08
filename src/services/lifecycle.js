import { recordAudit } from './audit.service.js';

// One lifecycle: a table of allowed status changes, optional guards per target
// status, and a compare-and-set write. Every *.state.js module is built with
// this, so status changes are checked and written the same way everywhere.
//
//   transitions  { from: [to, ...] }; a status with [] is terminal.
//   guards       { to: (doc, ctx) => boolean }; false means "not now" (returns null).
//   match        (doc, ctx) => extra filter fields that must still hold (revision, state).
//   update       (doc, to, ctx) => the update document for the write.
//
// transition(doc, to, ctx) throws on a change the table does not allow (a bug in
// the caller), returns null when a guard refuses or a concurrent write won the
// compare-and-set, and otherwise returns the saved document. With ctx.actor it
// records an audit entry for the change.
export function defineLifecycle({ name, model, field = 'status', transitions, guards = {}, match, update }) {
    const table = Object.freeze(Object.fromEntries(
        Object.entries(transitions).map(([from, to]) => [from, Object.freeze([...to])])));

    const canTransition = (from, to) => Object.hasOwn(table, from) && table[from].includes(to);

    async function transition(doc, to, ctx = {}) {
        const from = doc[field];
        if (!canTransition(from, to)) throw new Error(`${name}: ${from} -> ${to} is not an allowed transition`);
        if (guards[to] && !guards[to](doc, ctx)) return null;
        const saved = await model.findOneAndUpdate(
            { ...match(doc, ctx), _id: doc._id, [field]: from },
            update(doc, to, ctx),
            { new: true, session: ctx.session }
        ).lean();
        if (saved && ctx.actor) {
            await recordAudit(ctx.actor, `${name}.${to}`, { type: name, id: doc._id }, { from, to });
        }
        return saved;
    }

    return Object.freeze({ name, field, transitions: table, canTransition, transition });
}
