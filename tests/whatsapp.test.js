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
import { optOutWhatsappNumber, setWhatsappOptIn } from '../src/services/accounts/whatsapp-consent.service.js';
import { processNextNotification } from '../src/services/notifications/notification-delivery.service.js';
import { notificationEvents, queueNotifications } from '../src/services/notifications/notification.service.js';
import { whatsappSkipReasons } from '../src/services/notifications/providers/whatsapp-errors.js';
import { createWhatsappCloudChannel, graphVersion } from '../src/services/notifications/providers/whatsapp-cloud.provider.js';
import { createWhatsappLocalChannel } from '../src/services/notifications/providers/whatsapp-local.provider.js';
import { stopFilter, whatsappNumber } from '../src/services/notifications/whatsapp-number.js';
import { renderWhatsapp, whatsappTemplateFor, whatsappTemplateNames, whatsappTemplates } from '../src/services/notifications/whatsapp-templates.js';
import { applyWhatsappWebhook } from '../src/services/notifications/whatsapp-webhook.service.js';

const env = { NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json', OWNER_ALERT_WHATSAPP: '9123456780' };
const phoneDigits = '919876543210';

function fakeWhatsapp({ error } = {}) {
    const sent = [];
    return {
        sent,
        async send(message) {
            sent.push(message);
            if (error) throw error;
            return { providerMessageId: `wamid.fake${sent.length}` };
        }
    };
}

const reply = (status, body) => async () => ({ ok: status < 300, status, json: async () => body });

test('WhatsApp: templates, channels, delivery and webhook rules', async t => {
    const mongo = await MongoMemoryServer.create();
    const keys = [...Object.keys(env), 'STOREFRONT_ORIGINS'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const logged = [];
    const consoleLog = console.log, consoleError = console.error;
    try {
        Object.assign(process.env, env, { STOREFRONT_ORIGINS: 'https://shop.example' });
        console.log = (...args) => logged.push(args.join(' '));
        console.error = (...args) => logged.push(args.join(' '));
        await mongoose.connect(mongo.getUri(), { dbName: 'whatsapp_test' });
        await Promise.all([Notification.init(), User.init()]);
        const source = () => new mongoose.Types.ObjectId();
        const later = (ms = 1000) => new Date(Date.now() + ms);
        const reset = async () => { await Notification.deleteMany({}); logged.length = 0; };
        const rider = await User.create({
            username: 'wa-rider', fullname: 'Asha Rider', email: 'wa-rider@example.test', phone: '9876543210',
            password: ['Whatsapp', 'fixture', '2026'].join('-')
        });
        const optIn = async () => { await setWhatsappOptIn(rider._id, true); };
        const useChannel = whatsapp => setNotificationChannelsForTests({ whatsapp });
        const queueWhatsapp = async (event, data = {}, user = rider._id) => {
            await queueNotifications(event, { sourceId: source(), user, data: { linkId: 'abc123', ...data } });
            await Notification.deleteMany({ channel: 'email' });
        };

        await t.test('every outbox event maps to a WhatsApp template and every template is used', async () => {
            await reset();
            const used = new Set();
            for (const event of Object.keys(notificationEvents)) {
                await queueNotifications(event, { sourceId: source(), user: rider._id, data: { balanceDuePaise: 0 } });
                const rows = await Notification.find({ event, channel: 'whatsapp' }).lean();
                assert.ok(rows.length > 0, `${event} has a WhatsApp message`);
                for (const row of rows) {
                    assert.ok(whatsappTemplateNames.includes(row.template), `${row.template} is a known template`);
                    assert.equal(row.data.step, event);
                    used.add(row.template);
                }
            }
            assert.deepEqual(whatsappTemplateNames.filter(name => !used.has(name)), [], 'each template is used');
            assert.equal(whatsappTemplateNames.length, 13);
        });

        await t.test('the mapping follows the data where templates are shared', () => {
            const customer = (event, data = {}) => whatsappTemplateFor(event, 'customer', data);
            assert.equal(customer('order.paid', {}), 'order_confirmed');
            assert.equal(customer('order.shipped', {}), 'order_shipped');
            assert.equal(customer('order.delivered', {}), 'order_delivered');
            assert.equal(customer('enquiry.submitted', {}), 'enquiry_received');
            assert.equal(customer('quote.sent', {}), 'quote_ready');
            assert.equal(customer('quote.reminder', {}), 'quote_reminder');
            assert.equal(customer('quote.accepted', {}), 'payment_request');
            assert.equal(customer('quote.declined', {}), null, 'a customer who declined is not messaged');
            assert.equal(customer('custom_order.advance_paid', {}), 'payment_received');
            assert.equal(customer('custom_order.balance_paid', {}), 'payment_received');
            for (const step of ['in_production', 'quality_check', 'shipped', 'delivered']) assert.equal(customer(`custom_order.${step}`, {}), 'build_update');
            assert.equal(customer('custom_order.ready_for_dispatch', { balanceDuePaise: 0 }), 'build_update');
            assert.equal(customer('custom_order.ready_for_dispatch', { balanceDuePaise: 500000 }), 'payment_request');
            assert.equal(customer('custom_order.canceled', {}), 'order_canceled');
            assert.equal(customer('after_sales.approved', { kind: 'cancellation' }), 'order_canceled');
            for (const event of ['requested', 'rejected', 'completed']) assert.equal(customer(`after_sales.${event}`, { kind: 'return' }), 'request_update');
            assert.equal(customer('after_sales.approved', { kind: 'return' }), 'request_update');
            assert.equal(customer('refund.processed', {}), 'refund_processed');
            assert.equal(customer('refund.failed', {}), 'request_update');
            for (const event of Object.keys(notificationEvents)) assert.equal(whatsappTemplateFor(event, 'owner', {}), 'owner_alert');
        });

        await t.test('template bodies are short utility text with every variable sampled', async () => {
            const docs = await readFile(new URL('../docs/whatsapp-templates.md', import.meta.url), 'utf8');
            for (const [name, entry] of Object.entries(whatsappTemplates)) {
                const slots = [...entry.body.matchAll(/\{\{(\d)\}\}/g)].map(match => Number(match[1]));
                assert.deepEqual(slots, slots.map((_, index) => index + 1), `${name} numbers its variables from 1`);
                assert.equal(entry.sample.length, slots.length, `${name} has a sample for each variable`);
                assert.equal(entry.variables({}).length, slots.length, `${name} fills each variable`);
                assert.ok(!entry.body.startsWith('{{') && !entry.body.endsWith('}}'), `${name} neither starts nor ends with a variable`);
                assert.ok(!/\{\{\d\}\}\s*\{\{\d\}\}/.test(entry.body), `${name} has no adjacent variables`);
                assert.ok(entry.body.length <= 200 && entry.button.length <= 25, `${name} is short`);
                assert.ok(/^[a-z_]+$/.test(name), 'template names are lowercase with underscores');
                assert.ok(docs.includes(`\`${name}\``) && docs.includes(entry.body), `${name} is in docs/whatsapp-templates.md exactly as sent`);
            }
        });

        await t.test('rendering fills variables on one line and points the button at the storefront', () => {
            const shipped = renderWhatsapp('order_shipped', { orderRef: 'AB12', carrier: 'Fixture\nCouriers   Ltd', trackingNumber: 'T1', linkId: 'o1', step: 'order.shipped' });
            assert.deepEqual(shipped.variables, ['AB12', 'Fixture Couriers Ltd', 'T1']);
            assert.ok(shipped.text.includes('shipped with Fixture Couriers Ltd. Tracking number: T1.'));
            assert.deepEqual([shipped.buttonSuffix, shipped.buttonUrl], ['orders/o1', 'https://shop.example/orders/o1']);
            const suffix = (template, data) => renderWhatsapp(template, data).buttonSuffix;
            assert.equal(suffix('quote_ready', { linkId: 'e1', step: 'quote.sent' }), 'enquiries/e1');
            assert.equal(suffix('payment_request', { linkId: 'e1', step: 'quote.accepted', advancePaise: 1200000 }), 'enquiries/e1');
            assert.equal(suffix('payment_request', { linkId: 'c1', step: 'custom_order.ready_for_dispatch', balanceDuePaise: 5000 }), 'custom-orders/c1');
            assert.equal(suffix('build_update', { linkId: 'c1', step: 'custom_order.shipped' }), 'custom-orders/c1');
            assert.equal(suffix('request_update', { linkId: 'o1', step: 'after_sales.approved' }), 'orders/o1');
            assert.equal(suffix('refund_processed', { linkId: 'c1', step: 'refund.processed', sourceType: 'custom_order' }), 'custom-orders/c1');
            assert.equal(suffix('refund_processed', { linkId: 'o1', step: 'refund.processed', sourceType: 'order' }), 'orders/o1');
            assert.equal(suffix('owner_alert', { linkId: 'o1', step: 'order.paid' }), 'admin/orders/o1');
            assert.equal(suffix('owner_alert', { linkId: 'o1', step: 'payment.reconciliation_needed', kind: 'order' }), 'admin/orders/o1');
            assert.equal(suffix('owner_alert', { linkId: 'c1', step: 'quote.accepted' }), 'admin');
            assert.equal(renderWhatsapp('payment_request', { advancePaise: 1200000, enquiryRef: 'E1', step: 'quote.accepted', linkId: 'e1' }).variables[0], '₹12,000.00');
            assert.equal(renderWhatsapp('owner_alert', { orderRef: 'AB12', step: 'refund.failed', linkId: 'x' }).variables[0], 'Refund failed');
            assert.throws(() => renderWhatsapp('nope', {}), /Unknown WhatsApp template/);
        });

        await t.test('the Cloud channel sends a template message and keeps only the message id', async () => {
            const calls = [];
            const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.ABC' }] }) }; };
            const channel = createWhatsappCloudChannel({ token: 'wa_fixture_token', phoneNumberId: '1234567890', fetchImpl });
            const result = await channel.send({ to: '+919876543210', template: 'order_confirmed', data: { orderRef: 'AB12', totalPaise: 1250000, linkId: 'o1', step: 'order.paid' } });
            assert.deepEqual(result, { providerMessageId: 'wamid.ABC' });
            const [{ url, init }] = calls;
            assert.equal(url, `https://graph.facebook.com/${graphVersion}/1234567890/messages`);
            assert.equal(init.headers.Authorization, 'Bearer wa_fixture_token');
            assert.ok(init.signal instanceof AbortSignal);
            assert.deepEqual(JSON.parse(init.body), {
                messaging_product: 'whatsapp', to: phoneDigits, type: 'template',
                template: {
                    name: 'order_confirmed', language: { code: 'en' },
                    components: [
                        { type: 'body', parameters: [{ type: 'text', text: 'AB12' }, { type: 'text', text: '₹12,500.00' }] },
                        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'orders/o1' }] }
                    ]
                }
            });
            assert.throws(() => createWhatsappCloudChannel({ token: '', phoneNumberId: '1' }), /required/);
            await assert.rejects(createWhatsappCloudChannel({ token: 't', phoneNumberId: '1', fetchImpl: reply(200, {}) })
                .send({ to: '+919876543210', template: 'order_delivered', data: { orderRef: 'A' } }), /no message id/);
        });

        await t.test('Meta error codes that can never succeed are skipped, others retry', async () => {
            const failWith = code => createWhatsappCloudChannel({
                token: 't', phoneNumberId: '1',
                fetchImpl: reply(400, { error: { code, message: 'Recipient +919876543210 is invalid', error_data: { details: 'asha@example.test' } } })
            }).send({ to: '+919876543210', template: 'order_delivered', data: { orderRef: 'A' } });
            assert.deepEqual(whatsappSkipReasons, {
                132001: 'template_not_approved', 132015: 'template_not_approved', 132016: 'template_not_approved',
                132000: 'template_mismatch', 132012: 'template_mismatch', 131026: 'not_on_whatsapp', 131047: 'outside_window'
            });
            for (const [code, reason] of Object.entries(whatsappSkipReasons)) {
                await assert.rejects(failWith(Number(code)), error => error.skipReason === reason && error.providerCode === Number(code), String(code));
            }
            for (const code of [130429, 131056, 190, 0]) {
                await assert.rejects(failWith(code), error => error.skipReason === undefined, String(code));
            }
            await assert.rejects(failWith(131026), error => !/\+91|asha@|Recipient/.test(`${error.message} ${JSON.stringify(error)}`), 'no phone or detail in the error');
            const server = createWhatsappCloudChannel({ token: 't', phoneNumberId: '1', fetchImpl: async () => ({ ok: false, status: 502, json: async () => { throw new Error('html'); } }) });
            await assert.rejects(server.send({ to: '+919876543210', template: 'order_delivered', data: { orderRef: 'A' } }), error => error.skipReason === undefined);
        });

        await t.test('the local channel writes each message to a text file', async () => {
            const directory = await mkdtemp(join(tmpdir(), 'manly-wa-outbox-'));
            try {
                const { providerMessageId } = await createWhatsappLocalChannel({ directory }).send({
                    to: '+919876543210', template: 'quote_reminder', data: { enquiryRef: 'E5F6', validUntil: '2026-12-31T00:00:00.000Z', linkId: 'e1', step: 'quote.reminder' }
                });
                assert.match(providerMessageId, /^local-wa-/);
                const [file] = await readdir(directory);
                assert.match(file, /wa-quote_reminder.*\.txt$/);
                const text = await readFile(join(directory, file), 'utf8');
                assert.ok(text.includes('expires on 2026-12-31') && text.includes('https://shop.example/enquiries/e1'));
            } finally {
                await rm(directory, { recursive: true, force: true });
            }
        });

        await t.test('the container picks the WhatsApp channel for the mode and never runs local in production', () => {
            setNotificationChannelsForTests(null);
            const base = { NOTIFY_EMAIL_MODE: 'none' };
            assert.equal(notificationChannels(parseConfig({ ...base })).whatsapp.name, 'local');
            assert.equal(notificationChannels(parseConfig({ ...base, NOTIFY_WHATSAPP_MODE: 'cloud', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1' })).whatsapp.name, 'cloud');
            assert.equal(notificationChannels(parseConfig({ ...base, NOTIFY_WHATSAPP_MODE: 'none' })).whatsapp, undefined);
            assert.equal(notificationChannels(parseConfig({ ...base, NODE_ENV: 'production', NOTIFY_WHATSAPP_MODE: 'local' })).whatsapp, undefined);
        });

        await t.test('a customer is messaged only with consent, at the number they gave', async () => {
            await reset();
            const channel = fakeWhatsapp();
            useChannel(channel);
            await queueWhatsapp('order.paid', { orderRef: 'AB12', totalPaise: 5000 });
            assert.equal(await processNextNotification(later()), true);
            assert.deepEqual([channel.sent.length, (await Notification.findOne().lean()).skipReason], [0, 'no_consent']);

            await reset();
            await optIn();
            await queueWhatsapp('order.paid', { orderRef: 'AB12', totalPaise: 5000 });
            assert.equal(await processNextNotification(later()), true);
            assert.equal(channel.sent.length, 1);
            assert.deepEqual([channel.sent[0].to, channel.sent[0].template, channel.sent[0].data.step], ['+919876543210', 'order_confirmed', 'order.paid']);
            const row = await Notification.findOne().lean();
            assert.deepEqual([row.state, row.providerMessageId], ['sent', 'wamid.fake1']);
            const output = logged.join('\n');
            assert.ok(output.includes('"notification":"order.paid"') && output.includes('"channel":"whatsapp"'));
            for (const secret of ['9876543210', 'AB12', 'Asha', 'wa-rider@example.test', 'wamid']) assert.equal(output.includes(secret), false, 'logs carry no phone, text or ids');

            await reset();
            await queueWhatsapp('order.paid', { orderRef: 'AB12' });
            await User.updateOne({ _id: rider._id }, { $set: { phone: '9123456780' } });
            assert.equal(await processNextNotification(later()), true);
            assert.equal((await Notification.findOne().lean()).skipReason, 'no_phone', 'a changed phone voids consent given for the old one');
            await User.updateOne({ _id: rider._id }, { $set: { phone: '9876543210' } });

            await reset();
            await User.updateOne({ _id: rider._id }, { $set: { savedAddresses: [{ recipientName: 'Gift', phone: '+919000000001', addressLine1: 'x', locality: 'x', cityOrDistrict: 'x', stateOrUnionTerritory: 'x', pincode: '560001' }] } });
            await User.updateOne({ _id: rider._id }, { $set: { phone: null } });
            await queueWhatsapp('order.paid', { orderRef: 'AB12' });
            assert.equal(await processNextNotification(later()), true);
            assert.equal((await Notification.findOne().lean()).skipReason, 'no_phone');
            assert.equal(channel.sent.length, 1, 'an address phone is never messaged');
            await User.updateOne({ _id: rider._id }, { $set: { phone: '9876543210' } });
        });

        await t.test('a STOP between queueing and sending stops the message', async () => {
            await reset();
            const channel = fakeWhatsapp();
            useChannel(channel);
            await optIn();
            await queueWhatsapp('order.shipped', { orderRef: 'AB12', carrier: 'X', trackingNumber: 'T' });
            assert.equal(await optOutWhatsappNumber(phoneDigits), 1);
            assert.equal(await processNextNotification(later()), true);
            assert.equal(channel.sent.length, 0);
            assert.equal((await Notification.findOne().lean()).skipReason, 'no_consent');
            const user = await User.findById(rider._id).select('whatsappOptIn whatsappOptInNumber').lean();
            assert.deepEqual([user.whatsappOptIn, user.whatsappOptInNumber], [false, null]);
            assert.equal(await optOutWhatsappNumber(phoneDigits), 0, 'repeating a STOP changes nothing');
            assert.equal(await optOutWhatsappNumber('15551234567'), 0);
            assert.equal(stopFilter('919000000001').whatsappOptInNumber, '+919000000001');
            assert.equal(stopFilter('442071234567'), null);
            assert.equal(whatsappNumber({ whatsappOptIn: true, whatsappOptInNumber: '+919876543210', phone: '+91 98765 43210' }), null, 'unnormalisable phone');
            assert.equal(whatsappNumber({ whatsappOptIn: true, whatsappOptInNumber: '+919876543210', phone: '9876543210' }), '+919876543210');
        });

        await t.test('owner alerts go to OWNER_ALERT_WHATSAPP, or are skipped when it is unset', async () => {
            await reset();
            const channel = fakeWhatsapp();
            useChannel(channel);
            await queueNotifications('refund.failed', { sourceId: source(), user: rider._id, data: { refundRef: 'RF1', amountPaise: 5000, linkId: 'o1' } });
            await Notification.deleteMany({ channel: 'email', 'recipient.kind': 'owner' });
            await Notification.deleteMany({ 'recipient.kind': 'customer' });
            assert.equal(await processNextNotification(later()), true);
            assert.deepEqual([channel.sent[0].to, channel.sent[0].template, channel.sent[0].data.step], ['+919123456780', 'owner_alert', 'refund.failed']);
            await reset();
            delete process.env.OWNER_ALERT_WHATSAPP;
            try {
                await queueNotifications('refund.failed', { sourceId: source(), data: { refundRef: 'RF1' } });
                await Notification.deleteMany({ channel: 'email' });
                assert.equal(await processNextNotification(later()), true);
                assert.equal((await Notification.findOne().lean()).skipReason, 'no_recipient');
            } finally {
                process.env.OWNER_ALERT_WHATSAPP = env.OWNER_ALERT_WHATSAPP;
            }
        });

        await t.test('a Meta error that can never succeed marks the message skipped without retrying', async () => {
            for (const [code, reason] of [[132001, 'template_not_approved'], [131026, 'not_on_whatsapp'], [131047, 'outside_window']]) {
                await reset();
                await optIn();
                const channel = createWhatsappCloudChannel({
                    token: 't', phoneNumberId: '1', fetchImpl: reply(400, { error: { code, message: 'to +919876543210' } })
                });
                useChannel(channel);
                await queueWhatsapp('order.delivered', { orderRef: 'AB12' });
                assert.equal(await processNextNotification(later()), true);
                const row = await Notification.findOne().lean();
                assert.deepEqual([row.state, row.skipReason, row.attempts, row.lease], ['skipped', reason, 1, undefined]);
                assert.equal(await processNextNotification(later(60 * 60_000)), false, 'never retried');
                const output = logged.join('\n');
                assert.ok(output.includes(`"reason":"${reason}"`));
                assert.equal(output.includes('9876543210'), false);
            }
            await reset();
            const limited = createWhatsappCloudChannel({ token: 't', phoneNumberId: '1', fetchImpl: reply(429, { error: { code: 130429 } }) });
            useChannel(limited);
            await queueWhatsapp('order.delivered', { orderRef: 'AB12' });
            assert.equal(await processNextNotification(later()), true);
            const row = await Notification.findOne().lean();
            assert.deepEqual([row.state, row.attempts], ['pending', 1], 'a rate limit retries with backoff');
            assert.ok(logged.join('\n').includes('"providerCode":130429'));
        });

        await t.test('delivery callbacks only move forward, and repeats change nothing', async () => {
            await reset();
            const message = async id => (await Notification.create({
                event: 'order.paid', channel: 'whatsapp', recipient: { kind: 'owner' }, template: 'owner_alert', state: 'sent',
                providerMessageId: id, idempotencyKey: `cb-${id}`
            }))._id;
            const status = (id, state, code) => ({ id, status: state, ...(code && { errors: [{ code, title: 'asha@example.test' }] }) });
            const hook = (...statuses) => applyWhatsappWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { statuses } }] }] });
            const stateOf = async id => (await Notification.findById(id).lean());

            const a = await message('wamid.A');
            assert.equal((await hook(status('wamid.A', 'sent'))).statuses, 0, 'sent is not recorded: we set it ourselves');
            assert.equal((await hook(status('wamid.A', 'delivered'))).statuses, 1);
            assert.equal((await hook(status('wamid.A', 'delivered'))).statuses, 0, 'a replay changes nothing');
            assert.equal((await hook(status('wamid.A', 'read'))).statuses, 1);
            assert.equal((await hook(status('wamid.A', 'delivered'))).statuses, 0, 'delivered after read is ignored');
            assert.equal((await hook(status('wamid.A', 'failed', 131026))).statuses, 0, 'a failure after delivery is ignored');
            assert.deepEqual([(await stateOf(a)).deliveryState, (await stateOf(a)).state], ['read', 'sent']);

            const b = await message('wamid.B');
            assert.equal((await hook(status('wamid.B', 'read'))).statuses, 1, 'read without delivered is accepted');
            const c = await message('wamid.C');
            assert.equal((await hook(status('wamid.C', 'failed', 131026))).statuses, 1);
            let row = await stateOf(c);
            assert.deepEqual([row.state, row.skipReason, row.deliveryState, row.deliveryErrorCode], ['skipped', 'not_on_whatsapp', 'failed', 131026]);
            assert.equal((await hook(status('wamid.C', 'failed', 131026))).statuses, 0);
            const d = await message('wamid.D');
            assert.equal((await hook(status('wamid.D', 'failed', 130429))).statuses, 1);
            row = await stateOf(d);
            assert.deepEqual([row.state, row.skipReason, row.deliveryState, row.deliveryErrorCode], ['sent', undefined, 'failed', 130429]);
            assert.equal((await hook(status('wamid.D', 'failed', 130429))).statuses, 0);
            assert.equal((await stateOf(b)).deliveryState, 'read');
            const e = await message('wamid.E');
            await hook({ id: 'wamid.E', status: 'failed', errors: 'nonsense' }, { id: 7, status: 'read' }, null, { status: 'read' }, status('wamid.UNKNOWN', 'delivered'));
            assert.equal((await stateOf(e)).deliveryState, 'failed');
            const output = logged.join('\n');
            assert.ok(output.includes('whatsapp.webhook_applied'));
            for (const secret of ['wamid', 'asha@example.test', '131026']) assert.equal(output.includes(secret), false, 'logs carry counts only');
            const email = await Notification.create({
                event: 'order.paid', channel: 'email', recipient: { kind: 'owner' }, template: 'owner_order_paid', state: 'sent', providerMessageId: 'wamid.MAIL', idempotencyKey: 'cb-mail'
            });
            assert.equal((await hook(status('wamid.MAIL', 'delivered'))).statuses, 0, 'only WhatsApp messages take callbacks');
            assert.equal((await Notification.findById(email._id).lean()).deliveryState, undefined);
        });

        await t.test('a STOP reply opts the number out; other text and other numbers do not', async () => {
            await reset();
            await optIn();
            const text = (from, body, type = 'text') => applyWhatsappWebhook({
                object: 'whatsapp_business_account',
                entry: [{ changes: [{ field: 'messages', value: { messages: [{ from, id: 'wamid.IN', type, text: { body } }] } }] }]
            });
            for (const [from, body, type] of [[phoneDigits, 'Thanks!'], [phoneDigits, 'please do not stop'], ['919000000009', 'STOP'], [phoneDigits, 'STOP', 'image']]) {
                assert.equal((await text(from, body, type)).optOuts, 0, `${from} ${body} ${type}`);
            }
            assert.equal((await User.findById(rider._id).lean()).whatsappOptIn, true);
            assert.equal((await text(phoneDigits, ' stop. ')).optOuts, 1);
            const user = await User.findById(rider._id).lean();
            assert.deepEqual([user.whatsappOptIn, user.whatsappOptInNumber], [false, null]);
            assert.equal((await text(phoneDigits, 'STOP')).optOuts, 0, 'a repeat changes nothing');
            const output = logged.join('\n');
            assert.equal(output.includes(phoneDigits) || output.includes('STOP'), false);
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
