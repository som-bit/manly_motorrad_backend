import { config } from '../../../config.js';
import { isIndianPincode } from '../../../utils/customer-validation.js';

// Shipping provider for a fixed list of PINs from settings: SERVICEABLE_PINCODES (a comma list of PINs or
// ALL_INDIA) and FLAT_SHIPPING_PAISE. Read on every call, so a settings
// change applies without a restart. valid is false when either is malformed.
export function shippingRules() {
    const settings = config().checkout;
    const configured = (settings.serviceablePincodes ?? '').trim();
    const allIndia = configured.toUpperCase() === 'ALL_INDIA';
    const pincodes = configured.split(',').map(pin => pin.trim());
    const serviceablePincodesValid = allIndia || pincodes.every(isIndianPincode);
    const flatShipping = (settings.flatShippingPaise ?? '').trim();
    const shippingPaise = Number(flatShipping);
    const flatShippingPaiseValid = /^(?:0|[1-9][0-9]*)$/.test(flatShipping) && Number.isSafeInteger(shippingPaise);
    return {
        allIndia, pincodes, shippingPaise, serviceablePincodesValid, flatShippingPaiseValid,
        valid: serviceablePincodesValid && flatShippingPaiseValid
    };
}

export const shipsTo = (rules, pincode) => isIndianPincode(pincode) && (rules.allIndia || rules.pincodes.includes(pincode));

// Whether checkout ships to this PIN, without pricing anything.
export function serviceability(pincode) {
    const rules = shippingRules();
    if (!rules.valid) return { serviceable: false, reason: 'shipping_not_configured', shippingPaise: null };
    const serviceable = rules.allIndia || rules.pincodes.includes(pincode);
    return { serviceable, reason: serviceable ? null : 'destination_not_serviceable', shippingPaise: serviceable ? rules.shippingPaise : null };
}

export const staticPincodeProvider = Object.freeze({ name: 'static_pincode', rules: shippingRules, shipsTo, serviceability });
