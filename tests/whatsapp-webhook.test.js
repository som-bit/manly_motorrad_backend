import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { Notification } from '../src/models/notification.model.js';
import { User } from '../src/models/user.model.js';
import { setWhatsappOptIn } from '../src/services/accounts/whatsapp-consent.service.js';
import { withApi } from './helpers/harness.js';

const appSecret = ['wa', 'app', 'secret', 'fixture'].join('-');
const verifyToken = ['wa', 'verify', 'fixture'].join('-');
const sign = (raw, secret = appSecret) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

test('WhatsApp webhook: handshake, signature, statuses and STOP', async t => {
    const env = { WHATSAPP_APP_SECRET: appSecret, WHATSAPP_WEBHOOK_VERIFY_TOKEN: verifyToken };
    await withApi('whatsapp_webhook_test', { env }, async ctx => {
        const { origin, customer, logged } = ctx;
        const path = '/api/webhooks/whatsapp';
        await User.updateOne({ _id: customer._id }, { $set: { phone: '9876543210' } });
        await setWhatsappOptIn(customer._id, true);
        const post = (payload, { signature, type = 'application/json', headers = {} } = {}) => {
            const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
            return fetch(origin + path, {
                method: 'POST', body: raw,
                headers: { 'Content-Type': type, ...(signature !== null && { 'X-Hub-Signature-256': signature ?? sign(raw) }), ...headers }
            });
        };
        const event = value => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value }] }] });
        const sentMessage = id => Notification.create({
            event: 'order.paid', channel: 'whatsapp', recipient: { kind: 'owner' }, template: 'owner_alert', state: 'sent',
            providerMessageId: id, idempotencyKey: `hook-${id}`
        });

        await t.test('the handshake echoes hub.challenge as plain text for the right token only', async () => {
            const query = params => fetch(`${origin}${path}?${new URLSearchParams(params)}`);
            const requestId = randomUUID();
            const ok = await fetch(`${origin}${path}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=1158201444`, { headers: { 'X-Request-Id': requestId } });
            assert.equal(ok.status, 200);
            assert.equal(await ok.text(), '1158201444');
            assert.match(ok.headers.get('content-type'), /^text\/plain/);
            assert.equal(ok.headers.get('cache-control'), 'no-store');
            assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(ok.headers.get('x-request-id'), requestId);
            for (const params of [
                { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' },
                { 'hub.mode': 'unsubscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '1' },
                { 'hub.mode': 'subscribe', 'hub.challenge': '1' },
                { 'hub.verify_token': verifyToken, 'hub.challenge': '1' },
                { 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken },
                { 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '<script>alert(1)</script>' },
                { 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': 'x'.repeat(201) }
            ]) {
                const response = await query(params);
                assert.equal(response.status, 403, JSON.stringify(params));
                assert.equal((await response.json()).success, false);
            }
            assert.equal((await fetch(`${origin}${path}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.verify_token=x&hub.challenge=1`)).status, 403, 'a repeated token is not a string');
        });

        await t.test('a callback needs a valid signature over the exact raw body', async () => {
            const body = event({ statuses: [{ id: 'wamid.SIG', status: 'delivered' }] });
            await sentMessage('wamid.SIG');
            const raw = JSON.stringify(body);
            for (const signature of [null, '', 'sha256=', `sha256=${'0'.repeat(64)}`, sign(raw, 'other-secret'), sign(raw).slice(7), sign(raw).toUpperCase().replace('SHA256=', 'sha256=X')]) {
                assert.equal((await post(raw, { signature })).status, 403, String(signature));
            }
            assert.equal((await post(raw.replace('delivered', 'read'), { signature: sign(raw) })).status, 403, 'a tampered body');
            assert.equal((await post('{"object":', {})).status, 403, 'signed but not JSON');
            assert.equal((await post(raw, { type: 'text/plain' })).status, 403, 'not sent as JSON');
            assert.equal((await Notification.findOne({ providerMessageId: 'wamid.SIG' }).lean()).deliveryState, undefined);
            const requestId = randomUUID();
            const accepted = await post(raw, { headers: { 'X-Request-Id': requestId } });
            assert.equal(accepted.status, 200);
            assert.equal(accepted.headers.get('x-request-id'), requestId);
            assert.equal(accepted.headers.get('cache-control'), 'no-store');
            assert.deepEqual((await accepted.json()).data, { received: true });
            assert.equal((await Notification.findOne({ providerMessageId: 'wamid.SIG' }).lean()).deliveryState, 'delivered');
        });

        await t.test('statuses are idempotent and forward-only over HTTP', async () => {
            await sentMessage('wamid.ORDER');
            const send = status => post(event({ statuses: [{ id: 'wamid.ORDER', status, ...(status === 'failed' && { errors: [{ code: 131026 }] }) }] }));
            const stateOf = async () => (await Notification.findOne({ providerMessageId: 'wamid.ORDER' }).lean());
            for (const status of ['read', 'delivered', 'read', 'delivered']) assert.equal((await send(status)).status, 200);
            assert.equal((await stateOf()).deliveryState, 'read', 'delivered after read does not move it back');
            assert.equal((await send('failed')).status, 200);
            assert.deepEqual([(await stateOf()).deliveryState, (await stateOf()).state], ['read', 'sent']);
            await sentMessage('wamid.GONE');
            assert.equal((await post(event({ statuses: [{ id: 'wamid.GONE', status: 'failed', errors: [{ code: 131026 }] }] }))).status, 200);
            const gone = await Notification.findOne({ providerMessageId: 'wamid.GONE' }).lean();
            assert.deepEqual([gone.state, gone.skipReason, gone.deliveryState], ['skipped', 'not_on_whatsapp', 'failed']);
            assert.equal((await post(event({ statuses: [{ id: 'wamid.UNKNOWN', status: 'delivered' }] }))).status, 200, 'an unknown message is acknowledged so Meta does not retry');
            assert.equal((await post({ object: 'page', entry: [] })).status, 200);
            assert.equal((await post({ object: 'whatsapp_business_account', entry: 'nope' })).status, 200);
        });

        await t.test('a STOP reply opts the customer out, and a repeat is harmless', async () => {
            const stop = body => post(event({ messages: [{ from: '919876543210', id: 'wamid.IN', type: 'text', text: { body } }] }));
            assert.equal((await stop('Thanks')).status, 200);
            assert.equal((await User.findById(customer._id).lean()).whatsappOptIn, true);
            assert.equal((await stop('STOP')).status, 200);
            const user = await User.findById(customer._id).lean();
            assert.deepEqual([user.whatsappOptIn, user.whatsappOptInNumber], [false, null]);
            assert.equal((await stop('stop')).status, 200);
            assert.equal((await User.findById(customer._id).lean()).whatsappOptIn, false);
            assert.equal((await ctx.request('/api/users/me', { cookie: ctx.customerCookie })).body.data.user.whatsappOptIn, false);
        });

        await t.test('an oversized body is refused and a flood is rate limited', async () => {
            assert.equal((await post(JSON.stringify({ object: 'x', pad: 'x'.repeat(300_000) }))).status, 413);
            await AuthRateLimit.updateMany({}, { $set: { count: 1200 } });
            const limited = await post(event({}));
            assert.equal(limited.status, 429);
            assert.ok(Number(limited.headers.get('retry-after')) > 0);
            assert.equal((await fetch(`${origin}${path}?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=1`)).status, 429);
            await AuthRateLimit.deleteMany({});
        });

        await t.test('logs carry no phone numbers, message ids or text', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('whatsapp.webhook_applied'));
            for (const secret of [appSecret, verifyToken, '919876543210', '9876543210', 'wamid', 'STOP', 'Thanks']) {
                assert.equal(output.includes(secret), false, `logs leaked ${secret.slice(0, 6)}`);
            }
        });
    });
});
