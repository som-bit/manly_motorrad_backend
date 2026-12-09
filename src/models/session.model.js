import mongoose, { Schema } from 'mongoose';

const sessionSchema = new Schema({
    tokenHash: { type: String, required: true, unique: true, select: false },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    authVersion: { type: Number, required: true },
    expiresAt: { type: Date, required: true, expires: 0 }
}, { timestamps: true });

export const Session = mongoose.model('Session', sessionSchema);
