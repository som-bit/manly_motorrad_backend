import mongoose, { Schema } from 'mongoose';

// Storefront wording the owner edits from the dashboard. One document. Every
// text field is plain text; the storefront must render it as text, not HTML.
// A null text field means "not set": the storefront keeps its own copy.
export const siteContentDefaults = Object.freeze({
    hero: Object.freeze({ title: null, subtitle: null }),
    announcement: Object.freeze({ enabled: false, text: null, linkUrl: null }),
    about: Object.freeze({ text: null }),
    contact: Object.freeze({
        email: 'manlymotorrad@gmail.com',
        phone: '+91 70477 24530',
        address: 'Basirhat, North 24 Parganas, West Bengal 743411'
    }),
    social: Object.freeze({ instagram: null, youtube: null, facebook: null })
});

const nullableText = max => ({ type: String, trim: true, maxlength: max, default: null });
const part = fields => ({ type: new Schema(fields, { _id: false }), default: () => ({}) });

const schema = new Schema({
    _id: { type: String, default: 'site' },
    hero: part({ title: nullableText(120), subtitle: nullableText(300) }),
    announcement: part({ enabled: { type: Boolean, default: false }, text: nullableText(200), linkUrl: nullableText(2048) }),
    about: part({ text: nullableText(5000) }),
    contact: part({ email: nullableText(254), phone: nullableText(30), address: nullableText(300) }),
    social: part({ instagram: nullableText(2048), youtube: nullableText(2048), facebook: nullableText(2048) })
}, { timestamps: true });

export const SiteContent = mongoose.model('SiteContent', schema);
