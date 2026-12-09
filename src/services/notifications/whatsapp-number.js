import { normalizeIndianMobile } from '../../utils/customer-validation.js';

// What the sender and the STOP handler read, kept together so they cannot
// disagree. Consent is bound to the number the customer gave on their own
// profile (whatsappOptInNumber). Address phones are never used: they can be
// someone else's, such as a gift recipient who never agreed.
export const whatsappUserFields = 'phone whatsappOptIn whatsappOptInNumber';

// The number to message, or null when consent is off or the profile phone has
// changed since it was given (a new number needs a new opt-in).
export function whatsappNumber(user) {
    if (user.whatsappOptIn !== true || !user.whatsappOptInNumber) return null;
    return normalizeIndianMobile(user.phone) === user.whatsappOptInNumber ? user.whatsappOptInNumber : null;
}

// The digits Meta expects (country code, no plus) for an E.164 number.
export const whatsappDigits = number => number.replace(/\D/g, '');

// The users a STOP from this WhatsApp id (digits with country code) speaks for:
// everyone who opted in with that number.
export function stopFilter(from) {
    const local = /^91([6-9][0-9]{9})$/.exec(String(from))?.[1];
    return local ? { whatsappOptInNumber: `+91${local}` } : null;
}
