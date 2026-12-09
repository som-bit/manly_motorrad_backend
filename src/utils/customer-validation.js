import { invalid, text } from './request-validation.js';

const mobilePattern = /^(?:\+91)?([6-9][0-9]{9})$/;
export const isIndianPincode = value => typeof value === 'string' && /^[1-9][0-9]{5}$/.test(value);
export const normalizeIndianMobile = value => {
    const match = typeof value === 'string' && mobilePattern.exec(value.trim());
    return match ? `+91${match[1]}` : null;
};

export function indianMobile(value) {
    const phone = normalizeIndianMobile(value);
    if (!phone) invalid('phone', 'Use a 10-digit Indian mobile number or its +91 form');
    return phone;
}

// A consent flag: a JSON boolean, or with text the 'true' or 'false' of a form field.
export function optInFlag(value, field = 'whatsappOptIn', { text = false } = {}) {
    if (typeof value === 'boolean') return value;
    if (text && (value === 'true' || value === 'false')) return value === 'true';
    return invalid(field, 'Must be true or false');
}

export function productSlug(value) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) invalid('slug', 'Must be a lowercase product slug');
    return value;
}

const addressFields = {
    recipientName: 200, phone: 13, addressLine1: 250, locality: 150,
    cityOrDistrict: 150, stateOrUnionTerritory: 150, pincode: 6,
    label: 50, addressLine2: 250, landmark: 150
};
const optional = new Set(['label', 'addressLine2', 'landmark']);
export const addressKeys = Object.keys(addressFields);
export const requiredAddressKeys = addressKeys.filter(key => !optional.has(key));

export function addressValues(input) {
    return Object.fromEntries(Object.entries(input).map(([key, value]) => {
        if (key === 'phone') return [key, indianMobile(value)];
        if (key === 'pincode') {
            if (!isIndianPincode(value)) {
                invalid(key, 'Use a six-digit Indian PIN');
            }
            return [key, value];
        }
        if (optional.has(key) && (value === null || (typeof value === 'string' && !value.trim()))) {
            return [key, null];
        }
        return [key, text(value, key, addressFields[key])];
    }));
}
