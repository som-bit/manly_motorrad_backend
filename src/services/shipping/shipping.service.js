import { config } from '../../config.js';
import { getProviders } from '../../container.js';
import { StoreSettings, priceModes, maxFlatShippingPaise } from '../../models/store-settings.model.js';

export { priceModes, maxFlatShippingPaise };

// The owner's saved shipping settings over the CHECKOUT_* environment values,
// field by field, as the strings the provider reads.
function mergedSettings(saved) {
    const env = config().checkout;
    return {
        priceMode: saved?.priceMode ?? env.priceMode,
        flatShippingPaise: saved?.flatShippingPaise?.toString() ?? env.flatShippingPaise,
        serviceablePincodes: saved?.serviceablePincodes ?? env.serviceablePincodes
    };
}

// Read on every call, so a settings change applies without a restart.
export async function checkoutSettings(session = null) {
    const settings = await StoreSettings.findById('store').select('shipping').session(session).lean();
    return mergedSettings(settings?.shipping);
}

// Shipping through the configured provider. rules() gives what a checkout
// quote needs: { valid, shippingPaise, ... } for shipsTo(rules, pincode).
export const shippingRules = settings => getProviders().shipping.rules(settings);
export const shipsTo = (rules, pincode) => getProviders().shipping.shipsTo(rules, pincode);

// Whether checkout ships to this PIN, without pricing anything.
export async function serviceability(pincode) {
    return getProviders().shipping.serviceability(pincode, await checkoutSettings());
}

// The values checkout uses now, for the owner. null means unset or malformed.
export function shippingSettingsView(saved) {
    const settings = mergedSettings(saved);
    const rules = shippingRules(settings);
    const pincodes = rules.allIndia ? 'ALL_INDIA' : rules.pincodes;
    return {
        priceMode: priceModes.includes(settings.priceMode) ? settings.priceMode : null,
        flatShippingPaise: rules.flatShippingPaiseValid ? rules.shippingPaise : null,
        serviceablePincodes: rules.serviceablePincodesValid ? pincodes : null
    };
}
