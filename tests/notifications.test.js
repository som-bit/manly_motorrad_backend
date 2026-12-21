import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { parseConfig } from '../src/config.js';
import { notificationChannels, setNotificationChannelsForTests } from '../src/container.js';
import { Notification } from '../src/models/notification.model.js';
import { User } from '../src/models/user.model.js';
import { MAX_ATTEMPTS, processNextNotification, retryDelayMs } from '../src/services/notifications/notification-delivery.service.js';
import { notificationEvents, queueNotifications, shortRef } from '../src/services/notifications/notification.service.js';
import { startNotificationWorker } from '../src/services/notifications/notification-worker.js';
import { createLocalOutboxChannel } from '../src/services/notifications/providers/local-outbox.provider.js';
import { createResendChannel } from '../src/services/notifications/providers/resend.provider.js';
import { renderEmail, templateKeys, templates } from '../src/services/notifications/templates.js';

const env = { NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json', OWNER_ALERT_EMAIL: 'owner-alerts@example.test' };

// A channel that records every send and fails while failures remain.
function fakeChannel({ failures = 0 } = {}) {
    const sent = [];
    let remaining = failures;
    return {
        sent,
        async send(message) {
            sent.push(message);
            if (remaining === Infinity || remaining-- > 0) throw new Error('provider unavailable for rider@example.test');
            return { providerMessageId: `fake-${sent.length}` };
        }
    };
}

test('notifications: outbox, delivery and channels', async t => {
    const mongo = await MongoMemoryServer.create();
    const keys = [...Object.keys(env), 'STOREFRONT_ORIGINS'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const logged = [];
    const consoleLog = console.log, consoleError = console.error;
    try {
        Object.assign(process.env, env, { STOREFRONT_ORIGINS: 'https://shop.example' });
        console.log = (...args) => logged.push(args.join(' '));
        console.error = (...args) => logged.push(args.join(' '));
        await mongoose.connect(mongo.getUri(), { dbName: 'notifications_test' });
        await Notification.init();
        const rider = await User.create({
            username: 'notify-rider', fullname: 'Asha Rider', email: 'rider@example.test', password: ['Notification', 'fixture', '2026'].join('-')
        });
        const source = () => new mongoose.Types.ObjectId();
        const later = (ms = 1000) => new Date(Date.now() + ms);
        const reset = async () => { await Notification.deleteMany({}); logged.length = 0; };
        // Queues a change's messages, then drops the WhatsApp copies: these tests are about email.
        const queueEmail = async (...args) => {
            await queueNotifications(...args);
            await Notification.deleteMany({ channel: 'whatsapp' });
        };
        const useChannel = channel => setNotificationChannelsForTests({ email: channel });

        await t.test('every event enqueues its customer and owner messages', async () => {
            await reset();
            assert.equal(Object.keys(notificationEvents).length, 23);
            for (const [event, entry] of Object.entries(notificationEvents)) {
                const sourceId = source();
                await queueNotifications(event, { sourceId, user: rider._id, data: { orderRef: shortRef(sourceId) } });
                const rows = await Notification.find({ event, channel: 'email' }).lean();
                assert.deepEqual(rows.map(row => row.template).sort(), entry.to.map(([, template]) => template).sort(), event);
                assert.deepEqual(rows.map(row => row.recipient.kind).sort(), entry.to.map(([audience]) => audience).sort(), event);
                for (const row of rows) {
                    assert.deepEqual([row.channel, row.state, row.attempts], ['email', 'pending', 0], event);
                    assert.ok(templateKeys.includes(row.template), `${row.template} has a template`);
                    assert.equal(row.recipient.kind === 'owner' ? row.recipient.user : String(row.recipient.user),
                        row.recipient.kind === 'owner' ? undefined : String(rider._id));
                }
            }
            assert.deepEqual(templateKeys.filter(key => !Object.values(notificationEvents).some(({ to }) => to.some(([, name]) => name === key))), [],
                'every template is used by an event');
        });

        await t.test('an event with a customer message needs a user; owner alerts do not', async () => {
            await reset();
            await queueNotifications('order.paid', { sourceId: source(), data: {} });
            assert.deepEqual((await Notification.find({ channel: 'email' }).lean()).map(row => row.recipient.kind), ['owner']);
        });

        await t.test('the same change queues each message once', async () => {
            await reset();
            const sourceId = source();
            for (let repeat = 0; repeat < 3; repeat++) await queueNotifications('order.paid', { sourceId, user: rider._id, data: { totalPaise: 5 } });
            assert.equal(await Notification.countDocuments({ channel: 'email' }), 2);
            assert.equal(await Notification.countDocuments({ channel: 'whatsapp' }), 2, 'the same events queue their WhatsApp messages once too');
            await queueNotifications('order.paid', { sourceId: source(), user: rider._id, data: {} });
            assert.equal(await Notification.countDocuments({ channel: 'email' }), 4, 'another source queues its own');
            await queueNotifications('order.shipped', { sourceId, user: rider._id, data: {} });
            assert.equal(await Notification.countDocuments({ channel: 'email' }), 5, 'another event on the same source queues its own');
            const keys = (await Notification.find().lean()).map(row => row.idempotencyKey);
            assert.equal(new Set(keys).size, keys.length);
            assert.ok(keys.every(key => !key.includes('@')));
            await assert.rejects(Notification.create({
                event: 'order.paid', channel: 'email', recipient: { kind: 'owner' }, template: 'owner_order_paid', idempotencyKey: keys[0]
            }), { code: 11000 });
        });

        await t.test('only whitelisted ids, amounts and carrier details are stored', async () => {
            await reset();
            await queueEmail('order.shipped', {
                sourceId: source(), user: rider._id,
                data: {
                    orderRef: 'ABCD1234', carrier: 'Fixture Couriers', trackingNumber: 'FX123', note: 'free customer text',
                    declineReason: 'too dear', deliveryAddress: { pincode: '560001' }, email: 'rider@example.test', long: 'x'.repeat(500)
                }
            });
            const [row] = await Notification.find().lean();
            assert.deepEqual(row.data, { orderRef: 'ABCD1234', carrier: 'Fixture Couriers', trackingNumber: 'FX123' });
            await queueEmail('after_sales.requested', { sourceId: source(), user: rider._id, data: { requestRef: 'R', kind: 'return', details: 'free text', carrier: 'x' } });
            const request = await Notification.findOne({ event: 'after_sales.requested', 'recipient.kind': 'customer' }).lean();
            assert.deepEqual(request.data, { requestRef: 'R', kind: 'return' });
            assert.equal(JSON.stringify(await Notification.find().lean()).includes('@'), false);
            await assert.rejects(queueEmail('order.teleported', { sourceId: source(), user: rider._id }), /Unknown notification event/);
        });

        await t.test('delivery resolves the address at send time and records the provider id', async () => {
            await reset();
            const channel = fakeChannel();
            useChannel(channel);
            const sourceId = source();
            await queueEmail('order.paid', { sourceId, user: rider._id, data: { orderRef: shortRef(sourceId), totalPaise: 250000 } });
            const now = later();
            assert.equal(await processNextNotification(now), true);
            assert.equal(await processNextNotification(now), true);
            assert.equal(await processNextNotification(now), false, 'nothing else is due');
            const byTemplate = Object.fromEntries(channel.sent.map(message => [message.template, message]));
            assert.equal(byTemplate.order_paid.to, 'rider@example.test');
            assert.equal(byTemplate.order_paid.name, 'Asha');
            assert.equal(byTemplate.owner_order_paid.to, 'owner-alerts@example.test');
            assert.deepEqual(byTemplate.order_paid.data, { orderRef: shortRef(sourceId), totalPaise: 250000 });
            const rows = await Notification.find().lean();
            assert.ok(rows.every(row => row.state === 'sent' && row.attempts === 1 && row.providerMessageId.startsWith('fake-') && !row.lease && row.purgeAt));
            assert.ok(rows.every(row => String(row._id) === channel.sent.find(message => message.template === row.template).idempotencyKey));
            const output = logged.join('\n');
            assert.ok(output.includes('notification.finished') && output.includes('"event":"notification.finished"') && output.includes('"notification":"order.paid"') && output.includes('"state":"sent"'));
            for (const secret of ['rider@example.test', 'owner-alerts@example.test', 'Asha', 'Rider', '250000']) {
                assert.equal(output.includes(secret), false, 'logs carry only the event and state');
            }
        });

        await t.test('a message with nobody or nothing to send through is skipped', async () => {
            await reset();
            const channel = fakeChannel();
            useChannel(channel);
            await queueEmail('payment.reconciliation_needed', { sourceId: source(), data: { orderRef: 'A', kind: 'order' } });
            await queueEmail('order.delivered', { sourceId: source(), user: new mongoose.Types.ObjectId(), data: {} });
            delete process.env.OWNER_ALERT_EMAIL;
            try {
                while (await processNextNotification(later())) { /* drain */ }
            } finally {
                process.env.OWNER_ALERT_EMAIL = env.OWNER_ALERT_EMAIL;
            }
            assert.equal(channel.sent.length, 0);
            const rows = await Notification.find().lean();
            assert.deepEqual(rows.map(row => [row.state, row.skipReason]), [['skipped', 'no_recipient'], ['skipped', 'no_recipient']]);

            await reset();
            await Notification.create({
                event: 'order.paid', channel: 'whatsapp', recipient: { kind: 'customer', user: rider._id }, template: 'order_paid', idempotencyKey: 'wa-1'
            });
            assert.equal(await processNextNotification(later()), true);
            assert.deepEqual((await Notification.findOne().lean()).skipReason, 'channel_unavailable');
            assert.equal(channel.sent.length, 0);

            await reset();
            setNotificationChannelsForTests({});
            await queueEmail('order.delivered', { sourceId: source(), user: rider._id, data: {} });
            assert.equal(await processNextNotification(later()), true);
            assert.equal((await Notification.findOne().lean()).state, 'skipped', 'mode none keeps the outbox but sends nothing');
        });

        await t.test('a failed send retries with exponential backoff', async () => {
            await reset();
            const channel = fakeChannel({ failures: 2 });
            useChannel(channel);
            await queueEmail('order.delivered', { sourceId: source(), user: rider._id, data: {} });
            const start = later();
            assert.equal(await processNextNotification(start), true);
            let row = await Notification.findOne().lean();
            assert.deepEqual([row.state, row.attempts, row.lease], ['pending', 1, undefined]);
            assert.equal(row.availableAt.getTime(), start.getTime() + retryDelayMs(1));
            assert.equal(await processNextNotification(new Date(start.getTime() + retryDelayMs(1) - 1)), false, 'not due before the backoff ends');
            const second = new Date(start.getTime() + retryDelayMs(1));
            assert.equal(await processNextNotification(second), true);
            row = await Notification.findOne().lean();
            assert.deepEqual([row.state, row.attempts], ['pending', 2]);
            assert.equal(row.availableAt.getTime(), second.getTime() + retryDelayMs(2));
            assert.ok(retryDelayMs(2) === 2 * retryDelayMs(1) && retryDelayMs(40) <= 15 * 60000);
            assert.equal(await processNextNotification(new Date(second.getTime() + retryDelayMs(2))), true);
            row = await Notification.findOne().lean();
            assert.deepEqual([row.state, row.attempts, row.providerMessageId], ['sent', 3, 'fake-3']);
            const output = logged.join('\n');
            assert.ok(output.includes('notification.retry_scheduled'));
            assert.equal(output.includes('rider@example.test'), false, 'provider errors are never logged');
            assert.equal(JSON.stringify(row).includes('unavailable'), false, 'provider errors are never stored');
        });

        await t.test('a message that keeps failing ends as failed after the maximum attempts', async () => {
            await reset();
            const channel = fakeChannel({ failures: Infinity });
            useChannel(channel);
            await queueEmail('order.delivered', { sourceId: source(), user: rider._id, data: {} });
            let now = later();
            for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                assert.equal(await processNextNotification(now), true, `attempt ${attempt}`);
                now = new Date(now.getTime() + 15 * 60000);
            }
            const row = await Notification.findOne().lean();
            assert.deepEqual([row.state, row.attempts, row.lease], ['failed', MAX_ATTEMPTS, undefined]);
            assert.ok(row.purgeAt);
            assert.equal(channel.sent.length, MAX_ATTEMPTS);
            assert.equal(await processNextNotification(now), false, 'a failed message is not retried');
            assert.equal(channel.sent.length, MAX_ATTEMPTS);
            assert.equal(logged.join('\n').includes('rider@example.test'), false);
        });

        await t.test('a crashed claim is reclaimed after its lease, and attempts are still bounded', async () => {
            await reset();
            const channel = fakeChannel();
            useChannel(channel);
            await queueEmail('order.delivered', { sourceId: source(), user: rider._id, data: {} });
            const claimedAt = later();
            const claimed = await Notification.findOneAndUpdate({}, {
                $set: { state: 'processing', lease: 'crashed-worker', availableAt: new Date(claimedAt.getTime() + 120000) }, $inc: { attempts: 1 }
            }, { returnDocument: 'after' });
            assert.equal(await processNextNotification(claimedAt), false, 'a live lease is not taken');
            assert.equal(await processNextNotification(new Date(claimedAt.getTime() + 120001)), true);
            const row = await Notification.findById(claimed._id).lean();
            assert.deepEqual([row.state, row.attempts], ['sent', 2]);

            await reset();
            await queueEmail('order.delivered', { sourceId: source(), user: rider._id, data: {} });
            await Notification.updateOne({}, { $set: { state: 'processing', lease: 'crashed-worker', attempts: MAX_ATTEMPTS, availableAt: claimedAt } });
            assert.equal(await processNextNotification(later(5000)), false);
            assert.equal((await Notification.findOne().lean()).state, 'failed', 'a message that crashed out its attempts fails');
        });

        await t.test('the worker delivers a batch and stops cleanly', async () => {
            let due = 3;
            const calls = [];
            const stop = startNotificationWorker(async () => { calls.push(due); return due-- > 0; });
            await new Promise(resolve => setTimeout(resolve, 50));
            await stop();
            assert.deepEqual(calls, [3, 2, 1, 0]);
            const before = calls.length;
            await new Promise(resolve => setTimeout(resolve, 50));
            assert.equal(calls.length, before, 'no work after stop');

            const failing = startNotificationWorker(async () => { throw new Error('boom rider@example.test'); });
            await new Promise(resolve => setTimeout(resolve, 30));
            await failing();
            assert.ok(logged.join('\n').includes('notification.queue_unavailable'));
            assert.equal(logged.join('\n').includes('rider@example.test'), false);
        });

        await t.test('the Resend channel posts the email with an idempotency key and never exposes the response', async () => {
            const requests = [];
            const respond = (status, body) => async (url, init) => {
                requests.push({ url, init });
                return { ok: status < 300, status, json: async () => body };
            };
            const channel = createResendChannel({ apiKey: 're_fixture_key', from: 'Manly Motorrad <orders@shop.example>', fetchImpl: respond(200, { id: 'resend-msg-1' }) });
            const result = await channel.send({
                to: 'rider@example.test', name: 'Asha', template: 'order_shipped',
                data: { orderRef: 'ABCD1234', linkId: 'ord1', carrier: '<b>Fixture</b>', trackingNumber: 'FX123' }, idempotencyKey: 'notification-1'
            });
            assert.deepEqual(result, { providerMessageId: 'resend-msg-1' });
            const [{ url, init }] = requests;
            assert.equal(url, 'https://api.resend.com/emails');
            assert.equal(init.method, 'POST');
            assert.equal(init.headers.Authorization, 'Bearer re_fixture_key');
            assert.equal(init.headers['Idempotency-Key'], 'notification-1');
            assert.ok(init.signal instanceof AbortSignal);
            const body = JSON.parse(init.body);
            assert.deepEqual([body.from, body.to], ['Manly Motorrad <orders@shop.example>', ['rider@example.test']]);
            assert.match(body.subject, /ABCD1234/);
            assert.ok(body.html.includes('&lt;b&gt;Fixture&lt;/b&gt;') && !body.html.includes('<b>Fixture</b>'), 'html is escaped');
            assert.ok(body.text.includes('https://shop.example/orders/ord1'));

            for (const status of [401, 422, 429, 500]) {
                const failing = createResendChannel({ apiKey: 're_fixture_key', from: 'orders@shop.example', fetchImpl: respond(status, { message: 'rider@example.test is invalid' }) });
                await assert.rejects(failing.send({ to: 'rider@example.test', template: 'order_delivered', data: { orderRef: 'A' } }),
                    error => !error.message.includes('rider@example.test') && error.message.includes(String(status)));
            }
            const noId = createResendChannel({ apiKey: 're_fixture_key', from: 'orders@shop.example', fetchImpl: respond(200, {}) });
            await assert.rejects(noId.send({ to: 'rider@example.test', template: 'order_delivered', data: { orderRef: 'A' } }), /no message id/);
            assert.throws(() => createResendChannel({ apiKey: '', from: 'orders@shop.example' }), /required/);
            assert.throws(() => createResendChannel({ apiKey: 're_x', from: 'a@b.test\r\nBcc: x@y.test' }), /required/);
        });

        await t.test('the local channel writes each email to an html file', async () => {
            const directory = await mkdtemp(join(tmpdir(), 'manly-outbox-'));
            try {
                const channel = createLocalOutboxChannel({ directory });
                const { providerMessageId } = await channel.send({
                    to: 'rider@example.test', name: 'Asha', template: 'quote_sent',
                    data: { enquiryRef: 'EQ1', linkId: 'enq1', pricePaise: 1200000, advancePaise: 600000, balancePaise: 600000, leadMinDays: 10, leadMaxDays: 14, validUntil: '2026-12-31T00:00:00.000Z' }
                });
                assert.match(providerMessageId, /^local-/);
                const files = await readdir(directory);
                assert.equal(files.length, 1);
                assert.match(files[0], /quote_sent.*\.html$/);
                const html = await readFile(join(directory, files[0]), 'utf8');
                assert.ok(html.includes('₹12,000.00') && html.includes('https://shop.example/enquiries/enq1') && html.includes('Hi Asha,'));
            } finally {
                await rm(directory, { recursive: true, force: true });
            }
        });

        await t.test('every template renders, escapes its data and links the storefront', () => {
            const data = {
                orderRef: 'ORD<1>', enquiryRef: 'EQ1', requestRef: 'RQ1', refundRef: 'RF1', kind: 'return', stage: 'advance', totalPaise: 10000,
                amountPaise: 5000, pricePaise: 10000, advancePaise: 5000, balancePaise: 5000, leadMinDays: 3, leadMaxDays: 5, validUntil: '2026-12-31T00:00:00.000Z',
                carrier: 'Carrier "X"', trackingNumber: 'T&1', refundDuePaise: 5000
            };
            for (const key of Object.keys(templates)) {
                const { subject, html, text } = renderEmail(key, data, { name: 'A<b>' });
                assert.ok(subject && html.includes('https://shop.example/') && text.includes('https://shop.example/'), key);
                assert.equal(html.includes('ORD<1>') || html.includes('A<b>') || html.includes('Carrier "X"'), false, `${key} escapes data`);
                assert.equal(/undefined|NaN|\[object/.test(html + text + subject), false, `${key} has no blanks`);
            }
            assert.throws(() => renderEmail('nope', {}), /Unknown notification template/);
        });

        await t.test('links point at the real storefront routes', () => {
            const url = (template, data) => renderEmail(template, data).text.match(/https:\/\/\S+/)[0];
            assert.equal(url('order_paid', { linkId: 'o1' }), 'https://shop.example/orders/o1');
            assert.equal(url('quote_sent', { linkId: 'e1' }), 'https://shop.example/enquiries/e1');
            assert.equal(url('custom_shipped', { linkId: 'c1' }), 'https://shop.example/custom-orders/c1');
            assert.equal(url('refund_processed', { linkId: 'c1', sourceType: 'custom_order' }), 'https://shop.example/custom-orders/c1');
            assert.equal(url('refund_processed', { linkId: 'o1', sourceType: 'order' }), 'https://shop.example/orders/o1');
            assert.equal(url('owner_order_paid', { linkId: 'o1' }), 'https://shop.example/admin/orders/o1');
            assert.equal(url('owner_payment_check', { linkId: 'o1', kind: 'order' }), 'https://shop.example/admin/orders/o1');
            assert.equal(url('owner_payment_check', { linkId: 'c1', kind: 'custom_order' }), 'https://shop.example/admin');
            for (const key of ['owner_enquiry', 'owner_quote_accepted', 'owner_payment_received', 'owner_after_sales_requested', 'owner_refund_failed']) {
                assert.equal(url(key, { linkId: 'x' }), 'https://shop.example/admin', key);
            }
            assert.equal(url('order_paid', {}), 'https://shop.example/', 'no id falls back to the home page');
            for (const key of templateKeys) assert.equal(/\/(account|owner)\//.test(url(key, { linkId: 'x' })), false, key);
        });

        await t.test('the container picks the channel for the mode and refuses test channels in production', () => {
            setNotificationChannelsForTests(null);
            assert.equal(notificationChannels(parseConfig({ NODE_ENV: 'test' })).email.name, 'local');
            assert.equal(notificationChannels(parseConfig({ NOTIFY_EMAIL_MODE: 'resend', RESEND_API_KEY: 're_x', NOTIFY_EMAIL_FROM: 'a@b.test' })).email.name, 'resend');
            assert.deepEqual(notificationChannels(parseConfig({ NOTIFY_EMAIL_MODE: 'none', NOTIFY_WHATSAPP_MODE: 'none' })), {});
            assert.deepEqual(notificationChannels(parseConfig({ NODE_ENV: 'production', NOTIFY_EMAIL_MODE: 'local', NOTIFY_WHATSAPP_MODE: 'local' })), {}, 'local never runs in production');
            process.env.NODE_ENV = 'production';
            try {
                assert.throws(() => setNotificationChannelsForTests({ email: fakeChannel() }), /production/);
            } finally {
                process.env.NODE_ENV = 'test';
            }
        });
    } finally {
        console.log = consoleLog;
        console.error = consoleError;
        setNotificationChannelsForTests(null);
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await mongoose.disconnect();
        await mongo.stop();
    }
});
