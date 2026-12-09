import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi } from './helpers/harness.js';

const apex = 'https://manly-motorrad.example';
const www = 'https://www.manly-motorrad.example';

test('both the apex and www storefront origins are accepted, and nothing similar is', async () => {
    await withApi('storefront_origins_test', {}, async ({ origin, ownerCookie }) => {
        const previous = process.env.STOREFRONT_ORIGINS;
        process.env.STOREFRONT_ORIGINS = `${apex}, ${www}`;
        try {
            for (const allowed of [apex, www]) {
                const preflight = await fetch(`${origin}/api/users/login`, {
                    method: 'OPTIONS', headers: { Origin: allowed, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-requested-with' }
                });
                assert.equal(preflight.headers.get('access-control-allow-origin'), allowed, allowed);
                assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
                const read = await fetch(`${origin}/api/users/me`, { headers: { Origin: allowed, Cookie: ownerCookie } });
                assert.equal(read.headers.get('access-control-allow-origin'), allowed);
                const write = await fetch(`${origin}/api/users/logout`, {
                    method: 'POST', headers: { Origin: allowed, 'X-Requested-With': 'manly-storefront' }
                });
                assert.notEqual(write.status, 403, `${allowed} passes the CSRF check`);
            }
            for (const refused of ['https://evil.example', `${apex}.evil.example`, 'http://manly-motorrad.example', 'https://shop.manly-motorrad.example', `${apex}/`]) {
                const response = await fetch(`${origin}/api/users/me`, { headers: { Origin: refused } });
                assert.equal(response.headers.get('access-control-allow-origin'), null, refused);
                const write = await fetch(`${origin}/api/users/login`, {
                    method: 'POST', headers: { Origin: refused, 'X-Requested-With': 'manly-storefront', 'Content-Type': 'application/json' }, body: '{}'
                });
                assert.equal(write.status, 403, `${refused} is rejected by the CSRF check`);
            }
        } finally {
            process.env.STOREFRONT_ORIGINS = previous;
        }
    });
});
