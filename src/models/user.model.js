import mongoose, { Schema } from "mongoose";
import bcrypt from "bcrypt"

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
    refreashtoken: { type: String, select: false },
    authVersion: { type: Number, default: 0, select: false },
    resetTokenHash: { type: String, select: false },
    resetTokenExpiresAt: { type: Date, select: false },
    orders: [
        {
            type: Schema.Types.ObjectId,
            ref: 'Order'
        }
    ]
}, { timestamps: true });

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
