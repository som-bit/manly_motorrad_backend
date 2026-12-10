import test from 'node:test';
import assert from 'node:assert/strict';
import { withApi } from './helpers/harness.js';
import { parseConfig } from '../src/config.js';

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

test('outside production, each localhost origin also allows its 127.0.0.1 form', async () => {
    await withApi('storefront_loopback_test', {}, async ({ origin }) => {
        const previous = process.env.STOREFRONT_ORIGINS;
        process.env.STOREFRONT_ORIGINS = `http://localhost:3015, ${apex}`;
        const signup = from => fetch(`${origin}/api/users/register`, {
            method: 'POST', headers: { Origin: from, 'X-Requested-With': 'manly-storefront', 'Content-Type': 'application/json' }, body: '{}'
        });
        try {
            const allowed = 'http://127.0.0.1:3015';
            const preflight = await fetch(`${origin}/api/users/register`, {
                method: 'OPTIONS', headers: { Origin: allowed, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-requested-with' }
            });
            assert.equal(preflight.headers.get('access-control-allow-origin'), allowed);
            assert.equal((await signup(allowed)).status, 400, 'reaches input validation, past the origin check');
            for (const refused of ['http://127.0.0.1:3016', 'https://127.0.0.1:3015', 'https://127.0.0.1']) {
                assert.equal((await signup(refused)).status, 403, refused);
            }
        } finally {
            if (previous === undefined) delete process.env.STOREFRONT_ORIGINS;
            else process.env.STOREFRONT_ORIGINS = previous;
        }
    });
});

test('production allows only the listed origins', () => {
    const STOREFRONT_ORIGINS = 'http://localhost:3015';
    assert.deepEqual(parseConfig({ NODE_ENV: 'production', STOREFRONT_ORIGINS }).storefrontOrigins, ['http://localhost:3015']);
    assert.deepEqual(parseConfig({ NODE_ENV: 'development', STOREFRONT_ORIGINS }).storefrontOrigins, ['http://localhost:3015', 'http://127.0.0.1:3015']);
});
