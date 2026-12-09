import { getProviders } from '../../container.js';

// Shipping through the configured provider. rules() gives what a checkout
// quote needs: { valid, shippingPaise, ... } for shipsTo(rules, pincode).
export const shippingRules = () => getProviders().shipping.rules();
export const shipsTo = (rules, pincode) => getProviders().shipping.shipsTo(rules, pincode);

// Whether checkout ships to this PIN, without pricing anything.
export const serviceability = pincode => getProviders().shipping.serviceability(pincode);
