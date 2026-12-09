import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { Enquiry } from '../src/models/enquiry.model.js';
import { EnquiryPhoto } from '../src/models/enquiry-photo.model.js';
import { Notification } from '../src/models/notification.model.js';
import { User } from '../src/models/user.model.js';
import { provisionOwner } from '../scripts/provision-owner.js';

const image = format => sharp({ create: { width: 8, height: 8, channels: 3, background: '#335577' } })[format]().toBuffer();

test('custom-order enquiries: customer submission, photos, owner inbox and notes', async t => {
    const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    const keys = ['STOREFRONT_ORIGINS', 'NODE_ENV', 'MANLY_DEBUG', 'MANLY_LOG_FORMAT'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const logged = [];
    const consoleLog = console.log, consoleError = console.error;
    let server;
    try {
        Object.assign(process.env, { NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json' });
        console.log = (...args) => logged.push(args.join(' '));
        console.error = (...args) => logged.push(args.join(' '));
        await mongoose.connect(mongo.getUri(), { dbName: 'enquiries_test' });
        await Promise.all([AuthRateLimit.init(), Enquiry.init(), EnquiryPhoto.init()]);

        const password = 'Enquiry-fixture-2026';
        const owner = await User.create({ username: 'enquiry-owner', fullname: 'Enquiry Owner', email: 'enquiry-owner@example.test', password });
        await User.create({ username: 'enquiry-rider', fullname: 'Asha Rider', email: 'asha@example.test', phone: '+919876543210', password });
        await User.create({ username: 'other-rider', fullname: 'Other Rider', email: 'other@example.test', password });
        await provisionOwner(String(owner._id));

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;

        const request = async (path, { method = 'GET', body, form, cookie, csrf = true, headers = {} } = {}) => {
            const h = { ...headers };
            if (method !== 'GET' && csrf) Object.assign(h, { Origin: origin, 'X-Requested-With': 'manly-storefront' });
            if (body !== undefined) h['Content-Type'] = 'application/json';
            if (cookie) h.Cookie = cookie;
            const response = await fetch(origin + path, { method, headers: h, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
            const type = response.headers.get('content-type') ?? '';
            return {
                status: response.status, headers: response.headers,
                body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer())
            };
        };
        const login = async loginField => {
            const response = await request('/api/users/login', { method: 'POST', body: { loginField, password } });
            assert.equal(response.status, 200);
            return response.headers.getSetCookie()[0].split(';')[0];
        };
        const rider = await login('enquiry-rider');
        const otherRider = await login('other-rider');
        const ownerCookie = await login('enquiry-owner');
        const [png, jpeg] = await Promise.all([image('png'), image('jpeg')]);
        const valid = { modelName: 'Royal Enfield Continental GT 650', year: '2023', part: 'Tank cover', finish: 'forged_gloss' };
        const formOf = (fields, photos = []) => {
            const form = new FormData();
            for (const [key, value] of Object.entries(fields)) form.append(key, value);
            for (const [bytes, type, field = 'photos'] of photos) form.append(field, new Blob([bytes], { type }), 'photo');
            return form;
        };
        const submit = (fields, photos, cookie = rider, options = {}) =>
            request('/api/users/me/enquiries', { method: 'POST', form: formOf(fields, photos), cookie, ...options });
        const subtest = (name, fn) => t.test(name, async () => {
            await AuthRateLimit.deleteMany({});
            await fn();
        });
        let first, second;

        await subtest('only signed-in customers can submit, with CSRF markers and multipart', async () => {
            assert.equal((await submit(valid, [], null)).status, 401);
            assert.equal((await submit(valid, [], ownerCookie)).status, 403);
            assert.equal((await submit(valid, [], rider, { csrf: false })).status, 403);
            const json = await request('/api/users/me/enquiries', { method: 'POST', cookie: rider, body: valid });
            assert.equal(json.status, 415);
            assert.equal((await request('/api/users/me/enquiries')).status, 401);
            assert.equal((await request('/api/users/me/enquiries', { cookie: ownerCookie })).status, 403);
            assert.equal((await request('/api/owner/enquiries')).status, 401);
            assert.equal((await request('/api/owner/enquiries', { cookie: rider })).status, 403);
            assert.equal(await Enquiry.countDocuments(), 0);
        });

        await subtest('submission validates every field and photo before storing anything', async () => {
            const nextYear = new Date().getUTCFullYear() + 1;
            for (const [fields, field] of [
                [{ ...valid, modelName: undefined }, 'modelName'], [{ ...valid, modelName: '!!!' }, 'modelName'],
                [{ ...valid, year: '1949' }, 'year'], [{ ...valid, year: '20x5' }, 'year'], [{ ...valid, year: String(nextYear + 1) }, 'year'],
                [{ ...valid, part: ' ' }, 'part'], [{ ...valid, finish: 'chrome' }, 'finish'],
                [{ ...valid, finish: 'other' }, 'finishNote'], [{ ...valid, finishNote: 'shiny' }, 'finishNote'],
                [{ ...valid, notes: 'x'.repeat(2001) }, 'notes'], [{ ...valid, price: '100' }, 'price']
            ]) {
                await AuthRateLimit.deleteMany({});
                const clean = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
                const response = await submit(clean);
                assert.equal(response.status, 400, field);
                assert.equal(response.body.errors[0].field, field);
            }
            await AuthRateLimit.deleteMany({});
            const tooMany = await submit(valid, Array.from({ length: 6 }, () => [png, 'image/png']));
            assert.equal(tooMany.status, 400);
            assert.equal(tooMany.body.errors[0].field, 'photos');
            assert.equal((await submit(valid, [[png, 'image/png', 'photo']])).status, 400);
            const corrupt = await submit(valid, [[png, 'image/png'], [Buffer.from('not an image'), 'image/png']]);
            assert.equal(corrupt.status, 400);
            assert.match(corrupt.body.errors[0].message, /Photo 2/);
            assert.equal((await submit(valid, [[Buffer.alloc(4 * 1024 * 1024 + 1), 'image/jpeg']])).status, 413);
            assert.equal(await Enquiry.countDocuments(), 0);
            assert.equal(await EnquiryPhoto.countDocuments(), 0);
        });

        await subtest('a customer submits enquiries with reference photos', async () => {
            const requestId = randomUUID();
            const created = await submit({ ...valid, finish: 'other', finishNote: 'Satin clear over twill', notes: 'Match the stock tank lines.' },
                [[png, 'image/png'], [jpeg, 'image/jpeg']], rider, { headers: { 'X-Request-Id': requestId } });
            assert.equal(created.status, 201);
            assert.equal(created.headers.get('x-request-id'), requestId);
            assert.equal(created.headers.get('cache-control'), 'no-store');
            first = created.body.data.enquiry;
            assert.deepEqual({ ...first, id: undefined, photos: undefined, createdAt: undefined, updatedAt: undefined }, {
                id: undefined, status: 'submitted', bike: { modelName: valid.modelName, year: 2023 }, part: 'Tank cover',
                finish: 'other', finishNote: 'Satin clear over twill', notes: 'Match the stock tank lines.', photos: undefined,
                quotes: [], closedReason: null, createdAt: undefined, updatedAt: undefined
            });
            assert.equal(first.photos.length, 2);
            assert.equal(first.photos[0].url, `/api/users/me/enquiries/${first.id}/photos/${first.photos[0].id}`);
            assert.equal((await Enquiry.findById(first.id).lean()).bike.modelKey, 'royal-enfield-continental-gt-650');
            assert.equal(await EnquiryPhoto.countDocuments({ enquiry: first.id }), 2);

            const plain = await submit({ ...valid, finish: 'gloss_twill', notes: '' });
            assert.equal(plain.status, 201);
            second = plain.body.data.enquiry;
            assert.deepEqual([second.photos, second.notes, second.finishNote], [[], null, null]);
        });

        await subtest('customers see only their own enquiries and photos', async () => {
            const list = await request('/api/users/me/enquiries', { cookie: rider });
            assert.equal(list.status, 200);
            assert.deepEqual(list.body.data.enquiries.map(item => item.id), [second.id, first.id]);
            assert.equal(list.body.data.nextCursor, null);
            const firstPage = await request('/api/users/me/enquiries?limit=1', { cookie: rider });
            const nextPage = await request(`/api/users/me/enquiries?limit=1&cursor=${firstPage.body.data.nextCursor}`, { cookie: rider });
            assert.deepEqual(nextPage.body.data.enquiries.map(item => item.id), [first.id]);
            for (const query of ['limit=51', 'cursor=%%', 'status=submitted']) {
                assert.equal((await request(`/api/users/me/enquiries?${query}`, { cookie: rider })).status, 400, query);
            }
            assert.deepEqual((await request('/api/users/me/enquiries', { cookie: otherRider })).body.data.enquiries, []);
            assert.equal((await request(`/api/users/me/enquiries/${first.id}`, { cookie: otherRider })).status, 404);
            assert.equal((await request('/api/users/me/enquiries/nope', { cookie: rider })).status, 400);
            const detail = await request(`/api/users/me/enquiries/${first.id}`, { cookie: rider });
            assert.deepEqual(detail.body.data.enquiry, first);

            const photo = await request(first.photos[0].url, { cookie: rider });
            assert.equal(photo.status, 200);
            assert.equal(photo.headers.get('content-type'), 'image/png');
            assert.equal(photo.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(photo.headers.get('cache-control'), 'no-store');
            assert.ok(photo.body.equals(png));
            assert.equal((await request(first.photos[0].url, { cookie: otherRider })).status, 404);
            assert.equal((await request(`/api/users/me/enquiries/${second.id}/photos/${first.photos[0].id}`, { cookie: rider })).status, 404);
            assert.equal((await request(`/api/users/me/enquiries/${first.id}/photos/nope`, { cookie: rider })).status, 400);
        });

        await subtest('the owner inbox lists, filters and opens enquiries with customer contact', async () => {
            const inbox = await request('/api/owner/enquiries', { cookie: ownerCookie });
            assert.equal(inbox.status, 200);
            assert.equal(inbox.headers.get('cache-control'), 'no-store');
            const [newest, oldest] = inbox.body.data.enquiries;
            assert.deepEqual([newest.id, oldest.id], [second.id, first.id]);
            assert.deepEqual({ ...oldest, createdAt: undefined, updatedAt: undefined }, {
                id: first.id, status: 'submitted', bike: { modelName: valid.modelName, year: 2023 }, part: 'Tank cover',
                finish: 'other', photoCount: 2, noteCount: 0, latestQuoteStatus: null, customer: { name: 'Asha Rider' }, createdAt: undefined, updatedAt: undefined
            });
            const paged = await request('/api/owner/enquiries?limit=1', { cookie: ownerCookie });
            const rest = await request(`/api/owner/enquiries?limit=1&cursor=${paged.body.data.nextCursor}`, { cookie: ownerCookie });
            assert.deepEqual(rest.body.data.enquiries.map(item => item.id), [first.id]);
            assert.equal((await request('/api/owner/enquiries?status=submitted', { cookie: ownerCookie })).body.data.enquiries.length, 2);
            assert.deepEqual((await request('/api/owner/enquiries?status=closed', { cookie: ownerCookie })).body.data.enquiries, []);
            for (const query of ['status=open', 'sort=new', 'limit=0']) {
                assert.equal((await request(`/api/owner/enquiries?${query}`, { cookie: ownerCookie })).status, 400, query);
            }
            const detail = await request(`/api/owner/enquiries/${first.id}`, { cookie: ownerCookie });
            assert.deepEqual(detail.body.data.enquiry.customer, { name: 'Asha Rider', email: 'asha@example.test', phone: '+919876543210' });
            assert.deepEqual(detail.body.data.enquiry.ownerNotes, []);
            assert.equal(detail.body.data.enquiry.photos[1].url, `/api/owner/enquiries/${first.id}/photos/${first.photos[1].id}`);
            const photo = await request(detail.body.data.enquiry.photos[1].url, { cookie: ownerCookie });
            assert.equal(photo.headers.get('content-type'), 'image/jpeg');
            assert.ok(photo.body.equals(jpeg));
            assert.equal((await request(detail.body.data.enquiry.photos[1].url, { cookie: rider })).status, 403);
            assert.equal((await request(`/api/owner/enquiries/${new mongoose.Types.ObjectId()}`, { cookie: ownerCookie })).status, 404);
        });

        await subtest('owner notes stay internal and are bounded', async () => {
            const path = `/api/owner/enquiries/${first.id}/notes`;
            for (const body of [{}, { text: ' ' }, { text: 'x'.repeat(2001) }, { text: 'ok', pinned: true }]) {
                assert.equal((await request(path, { method: 'POST', cookie: ownerCookie, body })).status, 400, JSON.stringify(body));
            }
            assert.equal((await request(path, { method: 'POST', cookie: ownerCookie, csrf: false, body: { text: 'x' } })).status, 403);
            assert.equal((await request(path, { method: 'POST', cookie: rider, body: { text: 'x' } })).status, 403);
            const added = await request(path, { method: 'POST', cookie: ownerCookie, body: { text: 'Quote forged sheet; check tank badge clearance.' } });
            assert.equal(added.status, 201);
            assert.equal(added.body.data.enquiry.ownerNotes[0].text, 'Quote forged sheet; check tank badge clearance.');
            const customerView = await request(`/api/users/me/enquiries/${first.id}`, { cookie: rider });
            assert.doesNotMatch(JSON.stringify(customerView.body), /badge clearance|ownerNotes/);
            const inbox = await request('/api/owner/enquiries', { cookie: ownerCookie });
            assert.equal(inbox.body.data.enquiries.find(item => item.id === first.id).noteCount, 1);

            await Enquiry.collection.updateOne({ _id: new mongoose.Types.ObjectId(second.id) }, { $set: {
                ownerNotes: Array.from({ length: 200 }, () => ({ _id: new mongoose.Types.ObjectId(), text: 'n', createdAt: new Date() }))
            } });
            const full = await request(`/api/owner/enquiries/${second.id}/notes`, { method: 'POST', cookie: ownerCookie, body: { text: 'one more' } });
            assert.equal(full.status, 409);
            assert.equal(full.body.errors[0].code, 'notes_full');
            assert.equal((await request(`/api/owner/enquiries/${new mongoose.Types.ObjectId()}/notes`, {
                method: 'POST', cookie: ownerCookie, body: { text: 'x' }
            })).status, 404);
        });

        await subtest('customers withdraw and the owner closes open enquiries', async () => {
            const withdraw = (id, cookie = rider, extra = {}) => request(`/api/users/me/enquiries/${id}/withdraw`, { method: 'POST', cookie, ...extra });
            assert.equal((await withdraw(first.id, rider, { body: {} })).status, 400);
            assert.equal((await withdraw(first.id, otherRider)).status, 404);
            const withdrawn = await withdraw(first.id);
            assert.equal(withdrawn.status, 200);
            assert.equal(withdrawn.body.data.enquiry.status, 'withdrawn');
            assert.equal((await withdraw(first.id)).body.data.enquiry.status, 'withdrawn');

            const close = (id, body) => request(`/api/owner/enquiries/${id}/close`, { method: 'POST', cookie: ownerCookie, body });
            const notOpen = await close(first.id, { reason: 'Customer withdrew' });
            assert.equal(notOpen.status, 409);
            assert.equal(notOpen.body.errors[0].code, 'enquiry_not_open');
            assert.equal((await close(second.id, {})).status, 400);
            const closed = await close(second.id, { reason: 'We do not make this part for that model.' });
            assert.equal(closed.status, 200);
            assert.deepEqual([closed.body.data.enquiry.status, closed.body.data.enquiry.closedReason], ['closed', 'We do not make this part for that model.']);
            assert.equal((await close(second.id, { reason: 'again' })).status, 200);
            const late = await withdraw(second.id);
            assert.equal(late.status, 409);
            assert.equal(late.body.errors[0].code, 'enquiry_not_open');
            const seen = await request(`/api/users/me/enquiries/${second.id}`, { cookie: rider });
            assert.equal(seen.body.data.enquiry.closedReason, 'We do not make this part for that model.');
        });

        await subtest('submissions are rate limited per client', async () => {
            for (let attempt = 0; attempt < 10; attempt++) await submit({ ...valid, year: 'bad' });
            const limited = await submit(valid);
            assert.equal(limited.status, 429);
            assert.ok(Number(limited.headers.get('retry-after')) > 0);
        });

        await subtest('state changes queued their emails', async () => {
            const events = await Notification.distinct('event');
            for (const event of ['enquiry.submitted']) assert.ok(events.includes(event), `${event} was queued`);
            assert.equal(JSON.stringify(await Notification.find().lean()).includes('@'), false, 'the outbox stores no addresses');
        });

        await subtest('logs carry no enquiry details, contacts or identifiers', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('enquiry.created'), 'debug events are emitted');
            for (const secret of ['Continental', 'Tank cover', 'Satin clear', 'stock tank', 'badge clearance', 'asha@example.test',
                '9876543210', 'Asha Rider', first.id, first.photos[0].id, mongo.getUri()]) {
                assert.equal(output.includes(secret), false, 'log output leaked a sensitive value');
            }
        });
    } finally {
        console.log = consoleLog;
        console.error = consoleError;
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        if (server) await new Promise(resolve => server.close(resolve));
        await mongoose.disconnect();
        await mongo.stop();
    }
});
