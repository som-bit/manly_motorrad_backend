import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { AuthRateLimit } from '../src/models/auth-rate-limit.model.js';
import { Enquiry } from '../src/models/enquiry.model.js';
import { Notification } from '../src/models/notification.model.js';
import { User } from '../src/models/user.model.js';
import { provisionOwner } from '../scripts/provision-owner.js';

test('custom-order quotes: owner quoting, customer accept and decline, lazy expiry', async t => {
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
        await mongoose.connect(mongo.getUri(), { dbName: 'enquiry_quotes_test' });
        await Promise.all([AuthRateLimit.init(), Enquiry.init()]);

        const password = 'Quote-fixture-2026';
        const owner = await User.create({ username: 'quote-owner', fullname: 'Quote Owner', email: 'quote-owner@example.test', password });
        const riderUser = await User.create({ username: 'quote-rider', fullname: 'Quote Rider', email: 'quote-rider@example.test', password });
        await User.create({ username: 'quote-other', fullname: 'Other Rider', email: 'quote-other@example.test', password });
        await provisionOwner(String(owner._id));

        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = `http://127.0.0.1:${server.address().port}`;
        process.env.STOREFRONT_ORIGINS = origin;

        const request = async (path, { method = 'GET', body, cookie, csrf = true, headers = {} } = {}) => {
            const h = { ...headers };
            if (method !== 'GET' && csrf) Object.assign(h, { Origin: origin, 'X-Requested-With': 'manly-storefront' });
            if (body !== undefined) h['Content-Type'] = 'application/json';
            if (cookie) h.Cookie = cookie;
            const response = await fetch(origin + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
            return { status: response.status, headers: response.headers, body: await response.json() };
        };
        const login = async loginField => {
            const response = await request('/api/users/login', { method: 'POST', body: { loginField, password } });
            assert.equal(response.status, 200);
            return response.headers.getSetCookie()[0].split(';')[0];
        };
        const rider = await login('quote-rider');
        const otherRider = await login('quote-other');
        const ownerCookie = await login('quote-owner');
        const address = {
            recipientName: 'Quote Rider', phone: '9123456780', addressLine1: '7 Workshop Lane', locality: 'Indiranagar',
            cityOrDistrict: 'Bengaluru', stateOrUnionTerritory: 'Karnataka', pincode: '560038'
        };
        const addressOf = async cookie => {
            const created = await request('/api/users/me/addresses', { method: 'POST', cookie, body: address });
            assert.equal(created.status, 201);
            return created.body.data.addresses.at(-1).id;
        };
        const [addressId, secondAddressId, otherAddressId] = [await addressOf(rider), await addressOf(rider), await addressOf(otherRider)];

        const newEnquiry = async () => String((await Enquiry.create({
            user: riderUser._id, bike: { modelName: 'Ducati Monster', modelKey: 'ducati-monster', year: 2022 },
            part: 'Radiator guard', finish: 'matte_twill'
        }))._id);
        const inDays = days => new Date(Date.now() + days * 86400000).toISOString();
        const validQuote = {
            specs: 'Matte 2x2 twill radiator guard, 3 layers, stainless fixings.', pricePaise: 1234500,
            leadTime: { minDays: 14, maxDays: 21 }, paymentTerms: 'Balance before dispatch.', validUntil: inDays(14)
        };
        const sendQuote = (id, body = validQuote, cookie = ownerCookie, options = {}) =>
            request(`/api/owner/enquiries/${id}/quotes`, { method: 'POST', cookie, body, ...options });
        const decide = (id, quoteId, decision, body, cookie = rider, options = {}) =>
            request(`/api/users/me/enquiries/${id}/quotes/${quoteId}/${decision}`, { method: 'POST', cookie, body, ...options });
        const code = response => response.body.errors?.[0]?.code;

        const first = await newEnquiry();
        let firstQuote, secondQuote;

        await t.test('only the owner quotes and only the enquiry\'s customer decides', async () => {
            assert.equal((await sendQuote(first, validQuote, null)).status, 401);
            assert.equal((await sendQuote(first, validQuote, rider)).status, 403);
            assert.equal((await sendQuote(first, validQuote, ownerCookie, { csrf: false })).status, 403);
            const quoteId = new mongoose.Types.ObjectId();
            assert.equal((await decide(first, quoteId, 'accept', { addressId }, null)).status, 401);
            assert.equal((await decide(first, quoteId, 'accept', { addressId }, ownerCookie)).status, 403);
            assert.equal((await decide(first, quoteId, 'decline', {}, rider, { csrf: false })).status, 403);
            assert.equal((await Enquiry.findById(first).lean()).quotes.length, 0);
        });

        await t.test('quote input is validated strictly', async () => {
            const cases = [
                [{ ...validQuote, specs: ' ' }, 'specs'], [{ ...validQuote, specs: 'x'.repeat(4001) }, 'specs'],
                [{ ...validQuote, pricePaise: 12345.5 }, 'pricePaise'], [{ ...validQuote, pricePaise: '1234500' }, 'pricePaise'],
                [{ ...validQuote, pricePaise: 9999 }, 'pricePaise'], [{ ...validQuote, pricePaise: 100000000 }, 'pricePaise'],
                [{ ...validQuote, advancePaise: 4999 }, 'advancePaise'], [{ ...validQuote, advancePaise: 1234501 }, 'advancePaise'],
                [{ ...validQuote, advancePaise: 1234500 - 4999 }, 'advancePaise'],
                [{ ...validQuote, leadTime: undefined }, 'leadTime'], [{ ...validQuote, leadTime: { minDays: 14 } }, 'leadTime.maxDays'],
                [{ ...validQuote, leadTime: { minDays: 0, maxDays: 5 } }, 'leadTime.minDays'],
                [{ ...validQuote, leadTime: { minDays: 21, maxDays: 14 } }, 'leadTime.maxDays'],
                [{ ...validQuote, leadTime: { minDays: 1, maxDays: 2, weeks: 1 } }, 'leadTime'],
                [{ ...validQuote, paymentTerms: 'x'.repeat(501) }, 'paymentTerms'],
                [{ ...validQuote, validUntil: inDays(-1) }, 'validUntil'], [{ ...validQuote, validUntil: inDays(91) }, 'validUntil'],
                [{ ...validQuote, validUntil: '2027-01-01' }, 'validUntil'], [{ ...validQuote, currency: 'INR' }, 'currency']
            ];
            for (const [body, field] of cases) {
                const response = await sendQuote(first, JSON.parse(JSON.stringify(body)));
                assert.equal(response.status, 400, field);
                assert.equal(response.body.errors[0].field, field);
            }
            assert.equal((await sendQuote('nope')).status, 400);
            assert.equal((await sendQuote(new mongoose.Types.ObjectId())).status, 404);
            assert.equal((await Enquiry.findById(first).lean()).quotes.length, 0);
        });

        await t.test('the advance defaults to half the price, rounded up to whole paise', async () => {
            const requestId = randomUUID();
            const created = await sendQuote(first, validQuote, ownerCookie, { headers: { 'X-Request-Id': requestId } });
            assert.equal(created.status, 201);
            assert.equal(created.headers.get('x-request-id'), requestId);
            assert.equal(created.headers.get('cache-control'), 'no-store');
            const { enquiry } = created.body.data;
            assert.equal(enquiry.status, 'quoted');
            firstQuote = enquiry.quotes[0];
            assert.deepEqual({ ...firstQuote, id: undefined, createdAt: undefined }, {
                id: undefined, status: 'sent', specs: validQuote.specs, currency: 'INR', shippingIncluded: true,
                pricePaise: 1234500, advancePaise: 617250, balancePaise: 617250, leadTime: { minDays: 14, maxDays: 21 },
                paymentTerms: 'Balance before dispatch.', validUntil: validQuote.validUntil, createdAt: undefined,
                decidedAt: null, addressId: null, declineReason: null
            });
            const odd = await newEnquiry();
            const oddQuote = (await sendQuote(odd, { ...validQuote, pricePaise: 12345, paymentTerms: undefined })).body.data.enquiry.quotes[0];
            assert.deepEqual([oddQuote.advancePaise, oddQuote.balancePaise, oddQuote.paymentTerms], [6173, 6172, null]);
            const full = await newEnquiry();
            const fullQuote = (await sendQuote(full, { ...validQuote, advancePaise: 1234500 })).body.data.enquiry.quotes[0];
            assert.deepEqual([fullQuote.advancePaise, fullQuote.balancePaise], [1234500, 0]);
        });

        await t.test('a new quote supersedes the open one and customers see every quote', async () => {
            const revised = await sendQuote(first, { ...validQuote, pricePaise: 1500000, advancePaise: 500000 });
            assert.equal(revised.status, 201);
            const quotes = revised.body.data.enquiry.quotes;
            assert.deepEqual(quotes.map(quote => quote.status), ['superseded', 'sent']);
            secondQuote = quotes[1];
            assert.deepEqual([secondQuote.advancePaise, secondQuote.balancePaise], [500000, 1000000]);
            const inbox = await request('/api/owner/enquiries?status=quoted', { cookie: ownerCookie });
            assert.equal(inbox.body.data.enquiries.find(item => item.id === first).latestQuoteStatus, 'sent');
            const seen = await request(`/api/users/me/enquiries/${first}`, { cookie: rider });
            assert.deepEqual(seen.body.data.enquiry.quotes, quotes);
            assert.equal((await request(`/api/users/me/enquiries/${first}`, { cookie: otherRider })).status, 404);
        });

        await t.test('accepting checks the quote, the address and ownership', async () => {
            assert.equal((await decide(first, secondQuote.id, 'accept', {})).status, 400);
            assert.equal((await decide(first, secondQuote.id, 'accept', { addressId: 'home' })).status, 400);
            assert.equal((await decide(first, secondQuote.id, 'accept', { addressId, note: 'x' })).status, 400);
            assert.equal((await decide(first, 'nope', 'accept', { addressId })).status, 400);
            const foreignAddress = await decide(first, secondQuote.id, 'accept', { addressId: otherAddressId });
            assert.equal(foreignAddress.status, 404);
            assert.equal(foreignAddress.body.message, 'Address not found');
            assert.equal((await decide(first, secondQuote.id, 'accept', { addressId: otherAddressId }, otherRider)).status, 404);
            assert.equal((await decide(first, new mongoose.Types.ObjectId(), 'accept', { addressId })).status, 404);
            const stale = await decide(first, firstQuote.id, 'accept', { addressId });
            assert.equal(stale.status, 409);
            assert.equal(code(stale), 'quote_superseded');

            const accepted = await decide(first, secondQuote.id, 'accept', { addressId });
            assert.equal(accepted.status, 200);
            const { enquiry } = accepted.body.data;
            assert.equal(enquiry.status, 'accepted');
            const quote = enquiry.quotes[1];
            assert.deepEqual([quote.status, quote.addressId], ['accepted', addressId]);
            assert.ok(Date.parse(quote.decidedAt) > 0);
            assert.equal((await decide(first, secondQuote.id, 'accept', { addressId: addressId.toUpperCase() })).status, 200);
            assert.equal(code(await decide(first, secondQuote.id, 'accept', { addressId: secondAddressId })), 'quote_accepted');
            assert.equal(code(await decide(first, secondQuote.id, 'decline', {})), 'quote_accepted');
        });

        await t.test('an accepted enquiry is final for both sides', async () => {
            const requote = await sendQuote(first);
            assert.equal(requote.status, 409);
            assert.equal(code(requote), 'enquiry_not_open');
            assert.equal(code(await request(`/api/users/me/enquiries/${first}/withdraw`, { method: 'POST', cookie: rider })), 'enquiry_not_open');
            assert.equal(code(await request(`/api/owner/enquiries/${first}/close`, {
                method: 'POST', cookie: ownerCookie, body: { reason: 'x' }
            })), 'enquiry_not_open');
        });

        await t.test('declining keeps the enquiry open for a new quote', async () => {
            const id = await newEnquiry();
            const quote = (await sendQuote(id)).body.data.enquiry.quotes[0];
            assert.equal((await decide(id, quote.id, 'decline', { reason: 'x'.repeat(501) })).status, 400);
            assert.equal((await decide(id, quote.id, 'decline', { why: 'x' })).status, 400);
            const declined = await decide(id, quote.id, 'decline', { reason: 'Over my budget for now.' });
            assert.equal(declined.status, 200);
            assert.equal(declined.body.data.enquiry.status, 'declined');
            assert.deepEqual([declined.body.data.enquiry.quotes[0].status, declined.body.data.enquiry.quotes[0].declineReason],
                ['declined', 'Over my budget for now.']);
            assert.equal((await decide(id, quote.id, 'decline', {})).status, 200);
            assert.equal(code(await decide(id, quote.id, 'accept', { addressId })), 'quote_declined');
            const owner = await request(`/api/owner/enquiries/${id}`, { cookie: ownerCookie });
            assert.equal(owner.body.data.enquiry.quotes[0].declineReason, 'Over my budget for now.');

            const requote = await sendQuote(id, { ...validQuote, pricePaise: 1000000 });
            assert.equal(requote.status, 201);
            assert.equal(requote.body.data.enquiry.status, 'quoted');
            assert.deepEqual(requote.body.data.enquiry.quotes.map(entry => entry.status), ['declined', 'sent']);
            const blank = await decide(id, requote.body.data.enquiry.quotes[1].id, 'decline', {});
            assert.equal(blank.body.data.enquiry.quotes[1].declineReason, null);
        });

        await t.test('quotes past validUntil expire when read or decided', async () => {
            const expire = id => Enquiry.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) },
                { $set: { 'quotes.$[live].validUntil': new Date(Date.now() - 1000) } }, { arrayFilters: [{ 'live.status': 'sent' }] });

            const read = await newEnquiry();
            const readQuote = (await sendQuote(read)).body.data.enquiry.quotes[0];
            await expire(read);
            const seen = await request(`/api/users/me/enquiries/${read}`, { cookie: rider });
            assert.deepEqual([seen.body.data.enquiry.status, seen.body.data.enquiry.quotes[0].status], ['expired', 'expired']);
            assert.equal(code(await decide(read, readQuote.id, 'accept', { addressId })), 'quote_expired');

            const decided = await newEnquiry();
            const decidedQuote = (await sendQuote(decided)).body.data.enquiry.quotes[0];
            await expire(decided);
            const late = await decide(decided, decidedQuote.id, 'accept', { addressId });
            assert.equal(late.status, 409);
            assert.equal(code(late), 'quote_expired');
            assert.equal((await Enquiry.findById(decided).lean()).status, 'expired');

            const listed = await newEnquiry();
            await sendQuote(listed);
            await expire(listed);
            const inbox = await request('/api/owner/enquiries?status=expired', { cookie: ownerCookie });
            assert.ok(inbox.body.data.enquiries.some(item => item.id === listed && item.latestQuoteStatus === 'expired'));

            const renewed = await sendQuote(read, { ...validQuote, validUntil: inDays(30) });
            assert.equal(renewed.status, 201);
            assert.deepEqual(renewed.body.data.enquiry.quotes.map(entry => entry.status), ['expired', 'sent']);
        });

        await t.test('withdrawing or closing cancels a live quote', async () => {
            const withdrawn = await newEnquiry();
            const quote = (await sendQuote(withdrawn)).body.data.enquiry.quotes[0];
            const out = await request(`/api/users/me/enquiries/${withdrawn}/withdraw`, { method: 'POST', cookie: rider });
            assert.deepEqual([out.body.data.enquiry.status, out.body.data.enquiry.quotes[0].status], ['withdrawn', 'canceled']);
            assert.equal(code(await decide(withdrawn, quote.id, 'accept', { addressId })), 'enquiry_not_open');
            assert.equal(code(await sendQuote(withdrawn)), 'enquiry_not_open');

            const closed = await newEnquiry();
            await sendQuote(closed);
            const shut = await request(`/api/owner/enquiries/${closed}/close`, { method: 'POST', cookie: ownerCookie, body: { reason: 'Part discontinued.' } });
            assert.deepEqual([shut.body.data.enquiry.status, shut.body.data.enquiry.quotes[0].status], ['closed', 'canceled']);
        });

        await t.test('an enquiry holds at most 20 quotes', async () => {
            const id = await newEnquiry();
            const old = { specs: 'old', pricePaise: 10000, advancePaise: 5000, balancePaise: 5000, leadTime: { minDays: 1, maxDays: 2 },
                validUntil: new Date(), status: 'superseded', createdAt: new Date() };
            await Enquiry.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: {
                quotes: Array.from({ length: 20 }, () => ({ _id: new mongoose.Types.ObjectId(), ...old }))
            } });
            const full = await sendQuote(id);
            assert.equal(full.status, 409);
            assert.equal(code(full), 'quotes_full');
        });

        await t.test('state changes queued their emails', async () => {
            const events = await Notification.distinct('event');
            for (const event of ['quote.sent', 'quote.accepted', 'quote.declined']) assert.ok(events.includes(event), `${event} was queued`);
            assert.equal(JSON.stringify(await Notification.find().lean()).includes('@'), false, 'the outbox stores no addresses');
        });

        await t.test('logs carry no quote text, reasons, addresses or identifiers', () => {
            const output = logged.join('\n');
            assert.ok(output.includes('owner.enquiry_quoted') && output.includes('enquiry.quote_accepted'));
            for (const secret of ['radiator guard', 'Balance before dispatch', 'Over my budget', 'Part discontinued', 'Workshop Lane',
                '560038', '9123456780', first, firstQuote.id, addressId, mongo.getUri()]) {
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
