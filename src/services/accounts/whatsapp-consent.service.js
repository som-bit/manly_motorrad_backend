import { User } from '../../models/user.model.js';
import { ApiError } from '../../utils/api_error.js';
import { normalizeIndianMobile } from '../../utils/customer-validation.js';
import { stopFilter } from '../notifications/whatsapp-number.js';

// The fields that record consent. Opting in binds it to the profile phone given
// here; opting out clears the number.
export function consentFields(optIn, phone) {
    const number = optIn ? normalizeIndianMobile(phone) : null;
    if (optIn && !number) {
        const message = 'Add an Indian mobile number to your profile to get WhatsApp updates';
        throw new ApiError(400, 'Invalid request', [{ field: 'whatsappOptIn', message }]);
    }
    return { whatsappOptIn: optIn, whatsappOptInNumber: number, whatsappOptInAt: new Date() };
}

// Consent to WhatsApp messages. A plain $set that never bumps customerRevision,
// so saving it during checkout cannot stop the paid cart from clearing.
// Repeating the current value changes nothing, so the timestamp keeps the time
// consent really changed.
export async function setWhatsappOptIn(userId, optIn, session = null) {
    const user = await User.findOne({ _id: userId, isAdmin: { $ne: true } }).select('phone').session(session).lean();
    if (!user) throw new ApiError(401, 'Authentication required');
    const fields = consentFields(optIn, user.phone);
    const unchanged = optIn ? { whatsappOptIn: true, whatsappOptInNumber: fields.whatsappOptInNumber }
        : { whatsappOptIn: { $ne: true } };
    const result = await User.updateOne({ _id: userId, $nor: [unchanged] }, { $set: fields }, { session });
    return result.modifiedCount > 0;
}

// A STOP reply from a WhatsApp id: opts out every account that opted in with that number.
export async function optOutWhatsappNumber(from) {
    const filter = stopFilter(from);
    if (!filter) return 0;
    const result = await User.updateMany({ ...filter, whatsappOptIn: true },
        { $set: { whatsappOptIn: false, whatsappOptInNumber: null, whatsappOptInAt: new Date() } });
    return result.modifiedCount;
}
