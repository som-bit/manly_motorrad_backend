import { recordAudit } from './owner/audit.service.js';

// One lifecycle: a table of allowed status changes, optional guards per target
// status, and a compare-and-set write. Every *.state.js module is built with
// this, so status changes are checked and written the same way everywhere.
//
//   transitions   { from: [to, ...] }; a status with [] is terminal.
//   field         the stored path of the status ('status', 'fulfillment.status').
//   current       doc => the status the table uses (a legacy null can read as a default).
//   stored        doc => the raw stored value the write must still match.
//   alsoStoredAs  { status: [raw, ...] }: legacy raw values that read as a status
//                 (null for a field older documents lack); from/anyFrom match them too.
//   guards        { to: (doc, ctx) => boolean }; false means "not now" (returns null).
//   match         (doc, to, ctx) => extra filter fields that must still hold.
//   update        (doc, to, ctx) => the update document for the write.
//   writeOptions  extra write options (runValidators, writeConcern), or
//                 (doc, to, ctx) => options for options that vary (arrayFilters).
//   select, read  projection, and a finisher for the query (default .lean()).
//
// transition(doc, to, ctx) throws on a change the table does not allow (a bug in
// the caller), returns null when a guard refuses or a concurrent write won the
// compare-and-set, and otherwise returns the saved document. ctx.anyFrom matches
// every status the table lets reach `to` instead of the one in doc, and ctx.from
// an explicit list of sources (each checked against the table); ctx.read
// replaces the finisher for one call. With ctx.actor it records an audit entry.
//
// transitionMany(filter, to, ctx) moves every matching document from any source
// status of `to` (a lazy bulk change such as expiry); update gets a null doc.
export function defineLifecycle({
    name, model, field = 'status', current = doc => doc[field], stored = current, alsoStoredAs = {}, transitions,
    guards = {}, match = () => ({}), update, writeOptions = {}, select, read = query => query.lean()
}) {
    const table = Object.freeze(Object.fromEntries(
        Object.entries(transitions).map(([from, to]) => [from, Object.freeze([...to])])));
    const sources = Object.freeze(Object.fromEntries(Object.values(table).flat()
        .map(to => [to, Object.freeze(Object.keys(table).filter(from => table[from].includes(to)))])));

    const canTransition = (from, to) => Object.hasOwn(table, from) && table[from].includes(to);
    const storedValues = statuses => ({ $in: statuses.flatMap(status => [status, ...(alsoStoredAs[status] ?? [])]) });

    function statusFilter(doc, to, { anyFrom, from }) {
        if (from) {
            for (const source of from) {
                if (!canTransition(source, to)) throw new Error(`${name}: ${source} -> ${to} is not an allowed transition`);
            }
            return storedValues(from);
        }
        if (anyFrom) {
            if (!Object.hasOwn(sources, to)) throw new Error(`${name}: nothing may become ${to}`);
            return storedValues(sources[to]);
        }
        const source = current(doc);
        if (!canTransition(source, to)) throw new Error(`${name}: ${source} -> ${to} is not an allowed transition`);
        return stored(doc);
    }

    const optionsFor = (doc, to, ctx) => typeof writeOptions === 'function' ? writeOptions(doc, to, ctx) : writeOptions;

    async function transition(doc, to, ctx = {}) {
        const state = statusFilter(doc, to, ctx);
        if (guards[to] && !guards[to](doc, ctx)) return null;
        let query = model.findOneAndUpdate(
            { ...match(doc, to, ctx), _id: doc._id, [field]: state },
            update(doc, to, ctx),
            { ...optionsFor(doc, to, ctx), returnDocument: 'after', session: ctx.session }
        );
        if (select) query = query.select(select);
        const saved = await (ctx.read ?? read)(query);
        if (saved && ctx.actor) {
            await recordAudit(ctx.actor, `${name}.${to}`, { type: name, id: doc._id }, { from: current(doc), to });
        }
        return saved;
    }

    async function transitionMany(filter, to, ctx = {}) {
        if (!Object.hasOwn(sources, to)) throw new Error(`${name}: nothing may become ${to}`);
        return model.updateMany({ ...filter, [field]: storedValues(sources[to]) }, update(null, to, ctx),
            { ...optionsFor(null, to, ctx), session: ctx.session });
    }

    return Object.freeze({ name, field, transitions: table, sources, canTransition, transition, transitionMany });
}
