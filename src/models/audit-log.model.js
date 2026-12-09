import mongoose, { Schema } from 'mongoose';

export const auditRetentionDays = 730;

// One owner action. details holds only non-personal facts (statuses, counts,
// amounts in paise); never names, contacts, addresses or free text.
const auditLogSchema = new Schema({
    actor: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    action: { type: String, required: true, match: /^[a-z_]+\.[a-z_]+$/, immutable: true },
    targetType: { type: String, required: true, immutable: true },
    targetId: { type: String, default: null, immutable: true },
    requestId: { type: String, default: null, immutable: true },
    details: { type: Schema.Types.Mixed, default: null, immutable: true },
    expiresAt: { type: Date, required: true, expires: 0 }
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });

auditLogSchema.index({ createdAt: -1, _id: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1, _id: -1 });
auditLogSchema.index({ action: 1, createdAt: -1, _id: -1 });

export const AuditLog = mongoose.model('AuditLog', auditLogSchema);
