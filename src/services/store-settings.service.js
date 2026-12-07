import { StoreSettings } from '../models/store-settings.model.js';
import { recordAudit } from './audit.service.js';
import { defaultLowStockThreshold } from './inventory.service.js';

// Owner-only settings. Public settings stay on /api/store-settings.
export const invoiceDefaults = Object.freeze({
    legalName: null, gstin: null, addressLines: [], stateCode: null, email: null, phone: null,
    hsnCode: null, shippingSac: null, gstRatePercent: null, prefix: 'MM', terms: null
});
export const defaultReturnWindowDays = 7;
export const ownerSettingDefaults = Object.freeze({
    lowStockThreshold: defaultLowStockThreshold, returnWindowDays: defaultReturnWindowDays, invoice: invoiceDefaults
});
const ownerFields = Object.keys(ownerSettingDefaults);

function ownerView(settings) {
    const invoice = settings?.invoice ?? {};
    return {
        lowStockThreshold: settings?.lowStockThreshold ?? defaultLowStockThreshold,
        returnWindowDays: settings?.returnWindowDays ?? defaultReturnWindowDays,
        invoice: Object.fromEntries(Object.entries(invoiceDefaults).map(([key, value]) => [key, invoice[key] ?? value]))
    };
}

export async function getOwnerSettings() {
    return ownerView(await StoreSettings.findById('store').select(ownerFields.join(' ')).lean());
}

// updates uses dotted paths for invoice fields, e.g. { 'invoice.gstin': ... }.
export async function updateOwnerSettings(actor, updates) {
    let settings;
    const options = { new: true, runValidators: true };
    try {
        settings = await StoreSettings.findOneAndUpdate({ _id: 'store' }, { $set: updates }, { ...options, upsert: true, setDefaultsOnInsert: true }).lean();
    } catch (error) {
        if (error.code !== 11000) throw error;
        settings = await StoreSettings.findOneAndUpdate({ _id: 'store' }, { $set: updates }, options).lean();
    }
    await recordAudit(actor, 'settings.updated', { type: 'settings', id: 'store' }, { fieldCount: Object.keys(updates).length });
    return ownerView(settings);
}

export async function returnWindowDays() {
    const settings = await StoreSettings.findById('store').select('returnWindowDays').lean();
    return settings?.returnWindowDays ?? defaultReturnWindowDays;
}
