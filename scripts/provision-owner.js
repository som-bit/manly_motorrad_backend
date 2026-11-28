// Private operator entry point. Never imported by an HTTP route.
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { User } from '../src/models/user.model.js';

export async function provisionOwner(userId) {
    if (!mongoose.isObjectIdOrHexString(userId)) throw new Error('A valid existing account ID is required');
    // Detect legacy conflicts BEFORE creating the constraint or modifying accounts.
    const admins = await User.find({ isAdmin: true }).select('_id').lean();
    if (admins.length > 1) throw new Error('Multiple existing admins: resolve the conflict with Suvrangshu before enforcing the single-owner constraint');
    const user = await User.findById(userId).select('_id isAdmin');
    if (!user) throw new Error('Selected account does not exist');
    if (admins.length && String(admins[0]._id) !== String(user._id)) throw new Error('A different owner already exists');
    await User.collection.createIndex({ isAdmin: 1 }, {
        name: 'sole_owner', unique: true, partialFilterExpression: { isAdmin: true }
    });
    try {
        // No save hook, password write, replacement document, or new identity.
        await User.updateOne({ _id: user._id }, { $set: { isAdmin: true } });
    } catch (error) {
        if (error.code === 11000) throw new Error('A different owner was provisioned concurrently');
        throw error;
    }
    return { id: String(user._id), role: 'owner' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        if (!process.env.OWNER_MONGODB_URI || !process.env.OWNER_DB_NAME) {
            throw new Error('Explicit OWNER_MONGODB_URI and OWNER_DB_NAME are required; no application database fallback');
        }
        await mongoose.connect(process.env.OWNER_MONGODB_URI, { dbName: process.env.OWNER_DB_NAME });
        const result = await provisionOwner(process.argv[2]);
        console.log(`Owner provisioned: ${result.id}`);
    } catch (error) {
        console.error(error.code === 11000 ? 'Owner conflict; no replacement performed' : error.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}
