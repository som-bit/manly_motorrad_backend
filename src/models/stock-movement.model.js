import mongoose, { Schema } from 'mongoose';

// owner_set: the owner counted stock. order_reserved / order_released: a
// checkout reserved stock or gave it back. return_restock: a returned item
// or canceled item went back on the shelf (refType return: the after-sales request).
export const stockMovementReasons = ['owner_set', 'order_reserved', 'order_released', 'return_restock'];

const stockMovementSchema = new Schema({
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true, immutable: true },
    delta: { type: Number, required: true, validate: Number.isSafeInteger, immutable: true },
    stockAfter: { type: Number, default: null, immutable: true },
    reason: { type: String, enum: stockMovementReasons, required: true, immutable: true },
    refType: { type: String, enum: ['order', 'return', null], default: null, immutable: true },
    refId: { type: String, default: null, immutable: true },
    actor: { type: Schema.Types.ObjectId, ref: 'User', default: null, immutable: true }
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });

stockMovementSchema.index({ product: 1, createdAt: -1, _id: -1 });

export const StockMovement = mongoose.model('StockMovement', stockMovementSchema);
