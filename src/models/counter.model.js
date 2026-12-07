import mongoose, { Schema } from 'mongoose';

// Named monotonically increasing sequences, e.g. invoice:2026-27.
const counterSchema = new Schema({
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0 }
}, { versionKey: false });

export const Counter = mongoose.model('Counter', counterSchema);
