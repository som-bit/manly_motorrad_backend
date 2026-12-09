import { normalizeIndianMobile } from '../../utils/customer-validation.js';

// What the sender and the STOP handler read, kept together so they cannot
// disagree: the profile phone first, else the default saved address's phone.
export const whatsappUserFields = 'phone whatsappOptIn +savedAddresses +defaultAddressId';

export function whatsappNumber(user) {
    const addresses = user.savedAddresses ?? [];
    const fallback = addresses.find(address => String(address._id) === String(user.defaultAddressId)) ?? addresses[0];
    return normalizeIndianMobile(user.phone) ?? normalizeIndianMobile(fallback?.phone);
}

// The digits Meta expects (country code, no plus) for an E.164 number.
export const whatsappDigits = number => number.replace(/\D/g, '');

// The users a STOP from this WhatsApp id (digits with country code) speaks for:
// anyone whose profile phone or any saved address phone is that number.
export function stopFilter(from) {
    const local = /^91([6-9][0-9]{9})$/.exec(String(from))?.[1];
    if (!local) return null;
    return { $or: [{ phone: { $in: [local, `+91${local}`] } }, { 'savedAddresses.phone': `+91${local}` }] };
}
