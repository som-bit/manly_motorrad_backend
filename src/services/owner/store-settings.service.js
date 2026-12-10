import { StoreSettings, storeDefaults } from '../../models/store-settings.model.js';
import { recordAudit } from './audit.service.js';
import { defaultLowStockThreshold } from './inventory.service.js';
import { shippingSettingsView } from '../shipping/shipping.service.js';

// Public settings (/api/store-settings): business name and contact links.
export const publicSettingFields = Object.freeze(Object.keys(storeDefaults));
const publicView = value => Object.fromEntries(publicSettingFields.map(field => [field, value?.[field] ?? storeDefaults[field]]));

// Two first writers can both try to insert the single settings document; the
// loser retries as a plain update.
async function upsertSettings(updates, options) {
    try {
        return await StoreSettings.findOneAndUpdate({ _id: 'store' }, { $set: updates }, { ...options, upsert: true, setDefaultsOnInsert: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        return StoreSettings.findOneAndUpdate({ _id: 'store' }, { $set: updates }, options);
    }
}

export async function getPublicSettings() {
    return publicView(await StoreSettings.findById('store').lean());
}

// updates: validated public fields.
export async function updatePublicSettings(updates) {
    return publicView(await upsertSettings(updates, { returnDocument: 'after', runValidators: true }));
}

// Owner-only settings. Public settings stay on /api/store-settings.
const invoiceDefaults = Object.freeze({
    legalName: null, gstin: null, addressLines: [], stateCode: null, email: null, phone: null,
    hsnCode: null, shippingSac: null, gstRatePercent: null, prefix: 'MM', terms: null
});
const defaultReturnWindowDays = 7;
const ownerSettingDefaults = Object.freeze({
    lowStockThreshold: defaultLowStockThreshold, returnWindowDays: defaultReturnWindowDays, invoice: invoiceDefaults, shipping: null
});
const ownerFields = Object.keys(ownerSettingDefaults);

function ownerView(settings) {
    const invoice = settings?.invoice ?? {};
    return {
        lowStockThreshold: settings?.lowStockThreshold ?? defaultLowStockThreshold,
        returnWindowDays: settings?.returnWindowDays ?? defaultReturnWindowDays,
        invoice: Object.fromEntries(Object.entries(invoiceDefaults).map(([key, value]) => [key, invoice[key] ?? value])),
        shipping: shippingSettingsView(settings?.shipping)
    };
}

export async function getOwnerSettings() {
    return ownerView(await StoreSettings.findById('store').select(ownerFields.join(' ')).lean());
}

// updates uses dotted paths for nested fields, e.g. { 'invoice.gstin': ... }.
export async function updateOwnerSettings(actor, updates) {
    const settings = await upsertSettings(updates, { returnDocument: 'after', runValidators: true, lean: true });
    await recordAudit(actor, 'settings.updated', { type: 'settings', id: 'store' }, { fieldCount: Object.keys(updates).length });
    return ownerView(settings);
}

export async function returnWindowDays() {
    const settings = await StoreSettings.findById('store').select('returnWindowDays').lean();
    return settings?.returnWindowDays ?? defaultReturnWindowDays;
}
