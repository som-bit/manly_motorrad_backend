import mongoose, { Schema } from 'mongoose';

// The deduplication key is unique through MongoDB's primary key index.
const paymentEventSchema = new Schema({
    _id: { type: String, required: true },
    handledAt: { type: Date, required: true },
    orderStatus: String
}, { versionKey: false });

export const PaymentEvent = mongoose.model('PaymentEvent', paymentEventSchema);
