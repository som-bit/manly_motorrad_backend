import { SiteContent, siteContentDefaults } from '../../models/site-content.model.js';
import { recordAudit } from './audit.service.js';

export const siteContentSections = Object.freeze(Object.keys(siteContentDefaults));
export const siteContentFields = Object.freeze(Object.fromEntries(
    siteContentSections.map(section => [section, Object.keys(siteContentDefaults[section])])));

// Nothing is seeded: a missing document, section or field reads as its default.
// A stored null is the owner clearing a field, so only undefined falls back.
function view(stored) {
    return Object.fromEntries(siteContentSections.map(section => [section, Object.fromEntries(
        siteContentFields[section].map(field => {
            const value = stored?.[section]?.[field];
            return [field, value === undefined ? siteContentDefaults[section][field] : value];
        }))]));
}

export async function getSiteContent() {
    return view(await SiteContent.findById('site').lean());
}

// content: the whole validated document (every section and field).
export async function replaceSiteContent(actor, content) {
    const saved = await SiteContent.findOneAndUpdate({ _id: 'site' }, { $set: content },
        { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true, lean: true });
    await recordAudit(actor, 'site_content.replaced', { type: 'site_content', id: 'site' });
    return view(saved);
}
