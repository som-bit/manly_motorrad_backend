import mongoose, { Schema } from 'mongoose';

export const notificationChannels = ['email', 'whatsapp'];
export const notificationStates = ['pending', 'processing', 'sent', 'failed', 'skipped'];
export const notificationRetentionDays = 90;

// One message to send, queued in the same transaction as the change it reports.
// It holds a recipient reference (never an address), a template key and a small
// whitelisted data object, so no contact detail or customer text is stored here.
const schema = new Schema({
    event: { type: String, required: true },
    channel: { type: String, enum: notificationChannels, required: true },
    recipient: {
        kind: { type: String, enum: ['customer', 'owner'], required: true },
        user: { type: Schema.Types.ObjectId, ref: 'User', default: null }
    },
    template: { type: String, required: true },
    data: { type: Schema.Types.Mixed, default: {} },
    state: { type: String, enum: notificationStates, default: 'pending' },
    attempts: { type: Number, default: 0 },
    availableAt: { type: Date, default: Date.now },
    lease: String,
    providerMessageId: String,
    skipReason: String,
    // Provider delivery progress (WhatsApp status callbacks), kept apart from the send state.
    deliveryState: { type: String, enum: ['delivered', 'read', 'failed'] },
    deliveryErrorCode: Number,
    idempotencyKey: { type: String, required: true, unique: true },
    purgeAt: { type: Date, expires: 0 }
}, { timestamps: true, minimize: false });
schema.index({ state: 1, availableAt: 1 });
schema.index({ providerMessageId: 1 }, { sparse: true });
export const Notification = mongoose.model('Notification', schema);
