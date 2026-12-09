import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
    payload: { type: String, select: false }, // AES-256-GCM encrypted recipient/link/delivery flag
    state: { type: String, enum: ['pending', 'processing', 'sent', 'dropped', 'failed'], default: 'pending' },
    attempts: { type: Number, default: 0 },
    availableAt: { type: Date, default: Date.now },
    lease: String,
    expiresAt: { type: Date, required: true, expires: 0 }
}, { timestamps: true });
schema.index({ state: 1, availableAt: 1 });
export const RecoveryJob = mongoose.model('RecoveryJob', schema);
