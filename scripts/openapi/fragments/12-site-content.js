import { nullable, object, op, ref } from '../helpers.js';

const text = max => nullable({ type: 'string', minLength: 1, maxLength: max, description: 'Plain text. Render it as text, never as HTML.' });
const url = nullable({ type: 'string', format: 'uri', pattern: '^https://', maxLength: 2048 });

const properties = {
    hero: object({ title: text(120), subtitle: text(300) }),
    announcement: object({
        enabled: { type: 'boolean', description: 'true needs text.' }, text: text(200),
        linkUrl: nullable({ type: 'string', maxLength: 2048, description: 'An https URL, or a storefront path such as /collections/tank-covers.' })
    }),
    about: object({ text: text(5000) }),
    contact: object({
        email: nullable({ type: 'string', format: 'email' }),
        phone: nullable({ type: 'string', description: 'International number, for example +91 70477 24530.' }),
        address: text(300)
    }),
    social: object({ instagram: url, youtube: url, facebook: url })
};

export default {
    schemas: {
        SiteContent: object(properties, Object.keys(properties), {
            description: 'Storefront wording the owner edits. Null means not set: the storefront keeps its own copy. Defaults before the first save: contact is manlymotorrad@gmail.com, +91 70477 24530, "Basirhat, North 24 Parganas, West Bengal 743411"; announcement is off; everything else is null.'
        })
    },
    paths: {
        '/api/site-content': {
            get: op({
                tag: 'Catalog', summary: 'Site content', auth: 'public',
                description: 'Public. Cached for 60 seconds (Cache-Control: public, max-age=60).',
                data: ref('SiteContent')
            })
        },
        '/api/owner/site-content': {
            put: op({
                tag: 'Owner', summary: 'Replace site content', auth: 'owner', write: true,
                description: 'Replaces the whole document: send what GET /api/site-content returned, edited. Every section and field is required (null clears a field); unknown fields are rejected. Social URLs must be https on the network\'s own domain (instagram.com, youtube.com or youtu.be, facebook.com or fb.com).',
                body: ref('SiteContent'), data: ref('SiteContent')
            })
        }
    }
};
