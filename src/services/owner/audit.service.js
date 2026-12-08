import { AuditLog, auditRetentionDays } from '../../models/audit-log.model.js';
import { errorKind, log, requestContext } from '../../utils/logger.js';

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
