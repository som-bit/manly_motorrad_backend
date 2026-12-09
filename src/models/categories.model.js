import mongoose, { Schema } from "mongoose";

const categorySchema = new Schema({
    name: {
        type: String,
        required: true,
        unique: true,
        trim: true
    },
    description: {
        type: String,
        trim: true
    },
    parentCategory: {
        type: Schema.Types.ObjectId,
        ref: 'Categories',
        default: null
    },
    slug: { type: String, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/, default: undefined },
    sortOrder: { type: Number, default: 0 },
    subcategories: [
        {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Categories'
        }
    ]
}, { timestamps: true });

categorySchema.index({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $type: 'string' } } });

export const Categories = mongoose.model("Categories", categorySchema)
