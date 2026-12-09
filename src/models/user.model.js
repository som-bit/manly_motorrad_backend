import mongoose, { Schema } from "mongoose";
import bcrypt from "bcrypt"

const savedAddressSchema = new Schema({
    recipientName: { type: String, required: true },
    phone: { type: String, required: true },
    addressLine1: { type: String, required: true },
    locality: { type: String, required: true },
    cityOrDistrict: { type: String, required: true },
    stateOrUnionTerritory: { type: String, required: true },
    pincode: { type: String, required: true },
    label: { type: String, default: null },
    addressLine2: { type: String, default: null },
    landmark: { type: String, default: null }
});

const cartItemSchema = new Schema({
    slug: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1, max: 99, validate: Number.isInteger }
}, { _id: false });

const userSchema = new Schema({
    username: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        index: true,
    },
    fullname: {
        type: String,
        required: true,
        trim: true,
        index: true
    },
    avatar: {
        type: String,//cloudinary url
    },
    email: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        lowercase: true,
        // validating the email in model
        validate: {
            validator: (value) => /\S+@\S+\.\S+/.test(value),
            message: 'Please enter a valid email address'
        }
    },
    password: {
        type: String,
        required: [
            true, "Password is required"
        ],
        minlength: 8,
        select: false // Exclude password from query results; never trim new passwords
    },
    phone: {
        type: String,
        trim: true
    },
    address: {
        type: String,
        trim: true
    },
    isAdmin: {
        type: Boolean,
        default: false,
        required:true
    },
    // Consent to WhatsApp messages, bound to the profile phone it was given for
    // (whatsappOptInNumber, E.164); whatsappOptInAt is when it last changed.
    whatsappOptIn: { type: Boolean, default: false },
    whatsappOptInNumber: { type: String, default: null },
    whatsappOptInAt: { type: Date, default: null },
    refreashtoken: { type: String, select: false },
    authVersion: { type: Number, default: 0, select: false },
    resetTokenHash: { type: String, select: false },
    resetTokenExpiresAt: { type: Date, select: false },
    savedAddresses: { type: [savedAddressSchema], select: false },
    defaultAddressId: { type: Schema.Types.ObjectId, default: null, select: false },
    wishlist: { type: [String], select: false },
    cart: { type: [cartItemSchema], select: false },
    customerRevision: { type: Number, select: false },
    orders: [
        {
            type: Schema.Types.ObjectId,
            ref: 'Order'
        }
    ]
}, { timestamps: true });

userSchema.index({ whatsappOptInNumber: 1 }, { sparse: true });

// Pre-save hook for hashing the password
userSchema.pre("save", async function (next) {
    // If the password hasn't been modified, move to the next middleware
    if (!this.isModified("password")) return next();

    // Hash the password with salt rounds
    this.password = await bcrypt.hash(this.password, 10);  // Await bcrypt.hash
    next();  // Move to the next middleware or save the user
});


// designing custom methodes to validate a password via bcrypt library 
userSchema.methods.isPasswordCorrect = async function
    (password) {
    return await bcrypt.compare(password, this.password)
}

export const User = mongoose.model("User", userSchema)
