import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AuditLog } from '../src/models/audit-log.model.js';
import { SiteContent } from '../src/models/site-content.model.js';
import { assertOwnerGuards, withApi } from './helpers/harness.js';

const defaults = {
    hero: { title: null, subtitle: null },
    announcement: { enabled: false, text: null, linkUrl: null },
    about: { text: null },
    contact: { email: 'manlymotorrad@gmail.com', phone: '+91 70477 24530', address: 'Basirhat, North 24 Parganas, West Bengal 743411' },
    social: { instagram: null, youtube: null, facebook: null }
};
const edited = {
    hero: { title: 'Carbon fibre, made to order', subtitle: 'Parts for your Royal Enfield' },
    announcement: { enabled: true, text: 'Free shipping this week', linkUrl: '/collections/tank-covers' },
    about: { text: 'We build carbon parts in Basirhat.\nSecond paragraph.' },
    contact: { email: 'Hello@Example.COM', phone: '+91 98765 43210', address: 'Basirhat, West Bengal' },
    social: { instagram: 'https://www.instagram.com/manlymotorrad/', youtube: null, facebook: 'https://facebook.com/manlymotorrad' }
};
const clone = value => structuredClone(value);

test('site content: public defaults, owner replace, validation and guards', async t => {
    await withApi('site_content_test', {}, async ctx => {
        const { request, ownerCookie } = ctx;
        const put = (body, options = {}) => request('/api/owner/site-content', { method: 'PUT', cookie: ownerCookie, body, ...options });

        await t.test('a guest reads the defaults seeded from the current storefront values, without any stored document', async () => {
            assert.equal(await SiteContent.countDocuments(), 0);
            const requestId = randomUUID();
            const response = await request('/api/site-content', { headers: { 'X-Request-Id': requestId } });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('x-request-id'), requestId);
            assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
            assert.deepEqual(response.body.data, defaults);
            assert.equal((await request('/api/site-content?x=1')).status, 400);
        });
        await t.test('only the owner may write, with CSRF', async () => {
            await assertOwnerGuards(ctx, '/api/owner/site-content', { method: 'PUT', body: edited });
            assert.equal(await SiteContent.countDocuments(), 0);
        });
        await t.test('the owner replaces the content and guests see it at once', async () => {
            const requestId = randomUUID();
            const saved = await put(edited, { headers: { 'X-Request-Id': requestId } });
            assert.equal(saved.status, 200);
            assert.equal(saved.headers.get('x-request-id'), requestId);
            const expected = { ...edited, contact: { ...edited.contact, email: 'hello@example.com' } };
            assert.deepEqual(saved.body.data, expected);
            assert.deepEqual((await request('/api/site-content')).body.data, expected);
            assert.equal(await AuditLog.countDocuments({ action: 'site_content.replaced' }), 1);
            assert.doesNotMatch(JSON.stringify(await AuditLog.find({ action: 'site_content.replaced' }).lean()), /Basirhat|hello@/i, 'the audit trail carries no content');
        });
        await t.test('null clears a field, including a default', async () => {
            const cleared = clone(edited);
            cleared.contact = { email: null, phone: null, address: null };
            cleared.announcement = { enabled: false, text: null, linkUrl: null };
            const saved = await put(cleared);
            assert.equal(saved.status, 200);
            assert.deepEqual(saved.body.data.contact, { email: null, phone: null, address: null });
            assert.deepEqual((await request('/api/site-content')).body.data.contact, { email: null, phone: null, address: null });
        });
        await t.test('invalid content is rejected and nothing changes', async () => {
            const before = (await request('/api/site-content')).body.data;
            const bad = (mutate, label) => {
                const body = clone(edited);
                mutate(body);
                return [label, body];
            };
            const cases = [
                bad(b => delete b.about, 'missing section'),
                bad(b => { b.extra = {}; }, 'unknown section'),
                bad(b => delete b.hero.title, 'missing field'),
                bad(b => { b.hero.extra = 'x'; }, 'unknown field'),
                bad(b => { b.hero = 'text'; }, 'section not an object'),
                bad(b => { b.hero.title = ''; }, 'empty title'),
                bad(b => { b.hero.title = 'x'.repeat(121); }, 'long title'),
                bad(b => { b.hero.title = 7; }, 'title not a string'),
                bad(b => { b.about.text = 'a\u0000b'; }, 'control character'),
                bad(b => { b.announcement.enabled = 'yes'; }, 'enabled not boolean'),
                bad(b => { b.announcement.text = null; }, 'enabled without text'),
                bad(b => { b.announcement.linkUrl = 'javascript:alert(1)'; }, 'script link'),
                bad(b => { b.announcement.linkUrl = '//evil.example/x'; }, 'protocol-relative link'),
                bad(b => { b.announcement.linkUrl = 'http://example.com'; }, 'http link'),
                bad(b => { b.contact.email = 'not-an-email'; }, 'bad email'),
                bad(b => { b.contact.phone = '70477 24530'; }, 'phone without +'),
                bad(b => { b.contact.phone = '+12'; }, 'short phone'),
                bad(b => { b.social.instagram = 'https://evil.example/manlymotorrad'; }, 'wrong social host'),
                bad(b => { b.social.youtube = 'http://youtube.com/x'; }, 'http social'),
                bad(b => { b.social.facebook = 'https://user:pw@facebook.com/x'; }, 'credentials in social URL')
            ];
            for (const [label, body] of cases) assert.equal((await put(body)).status, 400, label);
            assert.equal((await put([])).status, 400);
            assert.equal((await put(JSON.stringify(edited), { headers: { 'Content-Type': 'text/plain' } })).status, 415);
            assert.deepEqual((await request('/api/site-content')).body.data, before);
        });
        await t.test('the public store settings contract is untouched', async () => {
            assert.deepEqual(Object.keys((await request('/api/store-settings')).body.data).sort(),
                ['businessDisplayName', 'instagram', 'supportEmail', 'whatsappNumber', 'youtube']);
        });
    });
});
