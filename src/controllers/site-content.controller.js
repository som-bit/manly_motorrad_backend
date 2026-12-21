import { ApiResponse } from '../utils/api_response.js';
import { asyncHandler } from '../utils/async_handler.js';
import { body, email, invalid, queryKeys } from '../utils/request-validation.js';
import { getSiteContent, replaceSiteContent, siteContentFields, siteContentSections } from '../services/owner/site-content.service.js';

const respond = (res, data) => res.status(200).json(new ApiResponse(200, data));

export const getPublicSiteContent = asyncHandler(async (req, res) => {
    queryKeys(req.query, []);
    // Public wording changes rarely; a minute of caching keeps the storefront fast.
    res.set('Cache-Control', 'public, max-age=60');
    return respond(res, await getSiteContent());
});

const optionalText = (value, field, max) => {
    if (value === null) return null;
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
        invalid(field, `Must be null or text of 1 to ${max} characters`);
    }
    return value.trim();
};

function httpsUrl(value, field, hosts) {
    if (value === null) return null;
    let url;
    try { url = new URL(typeof value === 'string' ? value : ''); } catch { invalid(field, 'Must be null or an HTTPS profile URL'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || (hosts && !hosts.includes(url.hostname))) {
        invalid(field, hosts ? `Must be an HTTPS URL on ${hosts.join(', ')}` : 'Must be null or an HTTPS URL');
    }
    return url.toString();
}

// An https URL, or a path on the storefront such as /collections/tank-covers.
function link(value, field) {
    if (typeof value === 'string' && /^\/(?![/\\])[^\s]*$/.test(value) && value.length <= 2048) return value;
    return httpsUrl(value, field);
}

const hostsOf = {
    instagram: ['instagram.com', 'www.instagram.com'],
    youtube: ['youtube.com', 'www.youtube.com', 'youtu.be'],
    facebook: ['facebook.com', 'www.facebook.com', 'fb.com', 'www.fb.com']
};
const limits = { 'hero.title': 120, 'hero.subtitle': 300, 'announcement.text': 200, 'about.text': 5000, 'contact.address': 300 };

function phone(value) {
    if (value === null) return null;
    const digits = typeof value === 'string' ? value.replace(/\D/g, '') : '';
    if (typeof value !== 'string' || !/^\+[1-9][0-9 ]*$/.test(value.trim()) || digits.length < 8 || digits.length > 15) {
        invalid('contact.phone', 'Must be null or an international number such as +91 70477 24530');
    }
    return value.trim();
}

function section(name, value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(name, 'Must be an object');
    for (const key of Object.keys(value)) if (!siteContentFields[name].includes(key)) invalid(`${name}.${key}`, 'Unsupported field');
    for (const key of siteContentFields[name]) if (!(key in value)) invalid(`${name}.${key}`, 'Required; use null to clear');
    return value;
}

function clean(name, value) {
    const input = section(name, value);
    const field = key => `${name}.${key}`;
    switch (name) {
        case 'announcement': {
            if (typeof input.enabled !== 'boolean') invalid(field('enabled'), 'Must be true or false');
            const text = optionalText(input.text, field('text'), limits['announcement.text']);
            if (input.enabled && !text) invalid(field('text'), 'An enabled announcement needs text');
            return { enabled: input.enabled, text, linkUrl: input.linkUrl === null ? null : link(input.linkUrl, field('linkUrl')) };
        }
        case 'contact':
            return {
                email: input.email === null ? null : email(input.email, field('email')),
                phone: phone(input.phone), address: optionalText(input.address, field('address'), limits['contact.address'])
            };
        case 'social':
            return Object.fromEntries(Object.keys(hostsOf).map(key => [key, httpsUrl(input[key], field(key), hostsOf[key])]));
        default:
            return Object.fromEntries(siteContentFields[name].map(key => [key, optionalText(input[key], field(key), limits[field(key)])]));
    }
}

// PUT replaces the whole document: send what GET returned, edited.
export const putSiteContent = asyncHandler(async (req, res) => {
    const input = body(req, siteContentSections);
    for (const name of siteContentSections) if (!(name in input)) invalid(name, 'Required');
    const content = Object.fromEntries(siteContentSections.map(name => [name, clean(name, input[name])]));
    return respond(res, await replaceSiteContent(req.user, content));
});
