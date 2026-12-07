import { StoreSettings, storeDefaults } from '../models/store-settings.model.js';
import { body, text, email, invalid } from '../utils/request-validation.js';
import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { log } from '../utils/logger.js';

const fields = Object.keys(storeDefaults);
const publicSettings = value => Object.fromEntries(fields.map(field => [field, value?.[field] ?? storeDefaults[field]]));
function social(value, field) {
    const result = text(value, field, 2048);
    let url;
    try { url = new URL(result); } catch { invalid(field, 'Must be a valid HTTPS social profile URL'); }
    const hosts = field === 'instagram' ? ['instagram.com', 'www.instagram.com'] : ['youtube.com', 'www.youtube.com', 'youtu.be'];
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password || url.port) {
        invalid(field, 'Must be a valid HTTPS social profile URL');
    }
    return url.toString();
}
export const getStoreSettings = asyncHandler(async (req, res) => {
    const settings = await StoreSettings.findById('store').lean();
    res.json(new ApiResponse(200, publicSettings(settings), 'Store settings retrieved successfully'));
});
export const updateStoreSettings = asyncHandler(async (req, res) => {
    const b = body(req, fields);
    if (!Object.keys(b).length) invalid('body', 'At least one store setting is required');
    const updates = {};
    for (const [field, value] of Object.entries(b)) {
        if (field === 'businessDisplayName') updates[field] = text(value, field, 200);
        else if (value === null) updates[field] = null;
        else if (field === 'supportEmail') updates[field] = email(value, field);
        else if (field === 'whatsappNumber') {
            if (typeof value !== 'string' || !/^\+[1-9][0-9]{7,14}$/.test(value)) invalid(field, 'Must be an international number such as +919876543210');
            updates[field] = value;
        } else updates[field] = social(value, field);
    }
    let settings;
    try {
        settings = await StoreSettings.findOneAndUpdate({ _id: 'store' }, { $set: updates }, { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        settings = await StoreSettings.findOneAndUpdate({ _id: 'store' }, { $set: updates }, { new: true, runValidators: true });
    }
    // Field count only: the values are contact details and stay out of logs.
    log('debug', 'store.settings_updated', { fieldCount: Object.keys(updates).length });
    res.json(new ApiResponse(200, publicSettings(settings), 'Store settings updated successfully'));
});
