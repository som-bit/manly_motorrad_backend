import test from 'node:test';
import assert from 'node:assert/strict';
import { Enquiry } from '../src/models/enquiry.model.js';
import { Notification } from '../src/models/notification.model.js';
import { sendQuoteReminders } from '../src/services/notifications/quote-reminder.service.js';
import { startNotificationWorker } from '../src/services/notifications/notification-worker.js';
import { withApi } from './helpers/harness.js';

const hour = 3_600_000;

test('quote reminders: one per quote, 48 hours before expiry', async t => {
    await withApi('quote_reminder_test', { replSet: true }, async ({ customer }) => {
        const now = new Date();
        const at = hours => new Date(now.getTime() + hours * hour);
        const quote = (validUntil, createdAt = at(-72), status = 'sent') => ({
            specs: 'Fixture quote', pricePaise: 2000000, advancePaise: 1000000, balancePaise: 1000000,
            leadTime: { minDays: 10, maxDays: 20 }, validUntil, createdAt, status
        });
        const enquiry = (quotes, status = 'quoted') => Enquiry.create({
            user: customer._id, bike: { modelName: 'Fixture 650', modelKey: 'fixture-650', year: 2024 },
            part: 'Tank cover', finish: 'gloss_twill', status, quotes
        });
        const reminders = () => Notification.find({ event: 'quote.reminder' }).lean();
        const reset = async () => { await Enquiry.deleteMany({}); await Notification.deleteMany({}); };

        await t.test('a quote expiring within 48h gets one reminder on email and WhatsApp', async () => {
            await reset();
            const due = await enquiry([quote(at(30))]);
            assert.equal(await sendQuoteReminders(now), 1);
            const rows = await reminders();
            assert.deepEqual(rows.map(row => row.channel).sort(), ['email', 'whatsapp']);
            assert.ok(rows.every(row => row.data.linkId === String(due._id)));
            assert.equal(await sendQuoteReminders(now), 0, 'a second sweep sends nothing');
            assert.equal(await sendQuoteReminders(at(2)), 0, 'nor later');
            assert.equal((await reminders()).length, 2);
            const stored = await Enquiry.findById(due._id).lean();
            assert.ok(stored.quotes[0].reminderQueuedAt);
        });

        await t.test('quotes outside the window, expired, too fresh or not live are left alone', async () => {
            await reset();
            await enquiry([quote(at(60))]);
            await enquiry([quote(at(-1))]);
            await enquiry([quote(at(10), at(-2))]);
            await enquiry([quote(at(10), at(-72), 'superseded')]);
            await enquiry([quote(at(10))], 'accepted');
            await enquiry([quote(at(10))], 'withdrawn');
            assert.equal(await sendQuoteReminders(now), 0);
            assert.equal((await reminders()).length, 0);
        });

        await t.test('only the live quote of a re-quoted enquiry is reminded', async () => {
            await reset();
            await enquiry([quote(at(20), at(-90), 'superseded'), quote(at(40))]);
            assert.equal(await sendQuoteReminders(now), 1);
            const [row] = await reminders();
            assert.equal(row.data.validUntil, at(40).toISOString());
        });

        await t.test('concurrent sweeps queue a single reminder', async () => {
            await reset();
            await enquiry([quote(at(12))]);
            const counts = await Promise.all([sendQuoteReminders(now), sendQuoteReminders(now), sendQuoteReminders(now)]);
            assert.equal(counts.reduce((a, b) => a + b, 0), 1);
            assert.equal((await reminders()).length, 2);
        });

        await t.test('the worker runs the sweep and stops cleanly', async () => {
            let swept = 0;
            const stop = startNotificationWorker(async () => false, async () => { swept++; return 0; });
            await stop();
            assert.equal(swept, 1, 'the sweep runs at startup');
        });
    });
});
