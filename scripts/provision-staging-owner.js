import mongoose from 'mongoose';
import { User } from '../src/models/user.model.js';
import { provisionOwner } from './provision-owner.js';

const { MONGODB_URL, MONGODB_DB_NAME } = process.env;
if (!MONGODB_URL?.startsWith('mongodb+srv://') || MONGODB_DB_NAME !== 'manly_motorrad_staging') {
    console.error('Expected the Manly Motorrad Atlas staging configuration.');
    process.exit(1);
}
let connected = false;
try {
    await mongoose.connect(MONGODB_URL, {
        dbName: MONGODB_DB_NAME, serverSelectionTimeoutMS: 10000, autoIndex: false, autoCreate: false
    });
    connected = true;
    const user = await User.findOne({ username: 'staging-owner' }).select('_id').lean();
    if (!user) throw new Error('Register the staging-owner account on port 3015 first.');
    await provisionOwner(String(user._id));
    console.log('Owner access is ready for staging-owner.');
} catch (error) {
    const safeMessages = [
        'Register the staging-owner account on port 3015 first.',
        'A different owner already exists',
        'A different owner was provisioned concurrently',
    ];
    console.error(safeMessages.includes(error.message)
        ? error.message : connected ? 'Staging owner provisioning failed.' : 'Could not connect to the staging database.');
    process.exitCode = 1;
} finally {
    await mongoose.disconnect();
}
