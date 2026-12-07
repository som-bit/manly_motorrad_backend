import { AuditLog, auditRetentionDays } from '../models/audit-log.model.js';
import { cursorFilter, cursorPage, newestFirst } from '../utils/cursor-page.js';
import { errorKind, log, requestContext } from '../utils/logger.js';

const detailValue = value => value === null || ['string', 'number', 'boolean'].includes(typeof value);

// Records an owner action. Auditing never blocks the action it describes: a
// failed write is logged and dropped.
export async function recordAudit(actor, action, target, details = null) {
    const safeDetails = details && Object.fromEntries(Object.entries(details).filter(([, value]) => detailValue(value)));
    try {
        await AuditLog.create({
            actor: actor._id ?? actor, action, targetType: target.type, targetId: target.id ? String(target.id) : null,
            requestId: requestContext.getStore()?.requestId ?? null, details: safeDetails,
            expiresAt: new Date(Date.now() + auditRetentionDays * 86_400_000)
        });
    } catch (error) {
        log('warn', 'audit.write_failed', { action, kind: errorKind(error) });
    }
}

export async function listAuditEntries({ targetType, targetId, action, cursor, limit }) {
    const conditions = [];
    if (targetType) conditions.push({ targetType });
    if (targetId) conditions.push({ targetId });
    if (action) conditions.push({ action });
    if (cursor) conditions.push({ $or: cursorFilter(cursor) });
    const rows = await AuditLog.find(conditions.length ? { $and: conditions } : {})
        .sort(newestFirst).limit(limit + 1).lean();
    const { page, nextCursor } = cursorPage(rows, limit);
    return {
        entries: page.map(entry => ({
            id: String(entry._id), actorId: String(entry.actor), action: entry.action,
            targetType: entry.targetType, targetId: entry.targetId, requestId: entry.requestId,
            details: entry.details ?? null, createdAt: entry.createdAt.toISOString()
        })),
        nextCursor
    };
}
