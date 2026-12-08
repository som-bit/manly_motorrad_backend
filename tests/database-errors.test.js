import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import { Session } from '../src/models/session.model.js';
import { Order } from '../src/models/orders.model.js';
import { mongoErrorFields, mongoErrorResponse } from '../src/utils/mongo-errors.js';

const { MongoNetworkError, MongoServerError, MongoServerSelectionError } = mongoose.mongo;
const serverSelection = message => new MongoServerSelectionError(message, { error: undefined, servers: new Map() });
import { startCheckoutExpiration, sweepHealthReporter } from '../src/services/checkout/checkout-expiration.js';

const unauthorized = () => new MongoServerError({
    code: 13, codeName: 'Unauthorized',
    errmsg: 'user is not allowed to do action [find] on [manly.sessions]'
});
const duplicateKey = () => new MongoServerError({
    code: 11000, codeName: 'DuplicateKey',
    errmsg: 'E11000 duplicate key error collection: manly.users index: email_1 dup key: { email: "rider@example.test" }'
});
const indexConflict = () => new MongoServerError({
    code: 85, codeName: 'IndexOptionsConflict',
    errmsg: 'An existing index has the same name as the requested index. Requested index: { v: 2, key: { status: 1 } }'
});

async function withLogs(work) {
    const keys = ['NODE_ENV', 'MANLY_DEBUG', 'MANLY_LOG_FORMAT'];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const consoleLog = console.log, consoleError = console.error;
    const logged = [];
    try {
        Object.assign(process.env, { NODE_ENV: 'test', MANLY_DEBUG: '1', MANLY_LOG_FORMAT: 'json' });
        const capture = (...args) => {
            try { logged.push(JSON.parse(args.join(' '))); } catch { logged.push({ raw: args.join(' ') }); }
        };
        console.log = capture;
        console.error = capture;
        await work(logged);
    } finally {
        console.log = consoleLog;
        console.error = consoleError;
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

test('mongo error fields keep code and operation but drop values and hosts', () => {
    assert.deepEqual(mongoErrorFields(unauthorized()), {
        kind: 'MongoServerError', mongoCode: 13, mongoCodeName: 'Unauthorized',
        mongoMessage: 'user is not allowed to do action [find] on [manly.sessions]'
    });
    assert.equal(mongoErrorFields(duplicateKey()).mongoMessage, 'duplicate key');
    const network = new MongoServerError({ errmsg: 'connection to cluster0-shard.mongodb.net:27017 closed, uri mongodb+srv://u:p@x/db' });
    assert.doesNotMatch(mongoErrorFields(network).mongoMessage, /mongodb\.net|u:p|27017/);
    assert.doesNotMatch(mongoErrorFields(indexConflict()).mongoMessage, /status/);
});

test('mongo error fields never carry a bare host name or address', () => {
    for (const message of [
        'getaddrinfo ENOTFOUND cluster0-shard-00-01.abcde.mongodb.net',
        'querySrv ENOTFOUND _mongodb._tcp.cluster0.abcde.mongodb.net',
        'connect ECONNREFUSED 10.1.2.3'
    ]) {
        const network = mongoErrorFields(new MongoNetworkError(message));
        assert.equal(network.kind, 'MongoNetworkError');
        assert.equal(network.mongoMessage, undefined, 'network errors log no message');
        const server = mongoErrorFields(new MongoServerError({ code: 6, codeName: 'HostUnreachable', errmsg: message }));
        assert.doesNotMatch(server.mongoMessage, /abcde|mongodb\.net|10\.1\.2\.3/, message);
    }
    assert.equal(mongoErrorFields(serverSelection('Server selection timed out: cluster0.abcde.mongodb.net')).mongoMessage, undefined);
    assert.deepEqual(mongoErrorFields(Object.assign(duplicateKey(), { keyPattern: { email: 1 }, keyValue: { email: 'rider@example.test' } })), {
        kind: 'MongoServerError', mongoCode: 11000, mongoCodeName: 'DuplicateKey', mongoMessage: 'duplicate key', mongoIndexKeys: ['email']
    });
});

test('only unavailability maps to 503; duplicate keys map to 409; other database errors are bugs', () => {
    const response = error => mongoErrorResponse(error)?.status ?? 500;
    const transient = new MongoServerError({ code: 112, codeName: 'WriteConflict', errmsg: 'write conflict' });
    transient.addErrorLabel('TransientTransactionError');
    const cases = [
        [new MongoNetworkError('connection closed'), 503],
        [serverSelection('Server selection timed out'), 503],
        [Object.assign(new mongoose.Error('Operation `sessions.findOne()` buffering timed out after 10000ms')), 503],
        [new MongoServerError({ code: 91, codeName: 'ShutdownInProgress', errmsg: 'shutting down' }), 503],
        [new MongoServerError({ code: 10107, codeName: 'NotWritablePrimary', errmsg: 'not primary' }), 503],
        [transient, 503],
        [unauthorized(), 503],
        [duplicateKey(), 409],
        [new MongoServerError({ code: 2, codeName: 'BadValue', errmsg: 'unknown operator: $foo' }), 500],
        [new MongoServerError({ code: 121, codeName: 'DocumentValidationFailure', errmsg: 'Document failed validation' }), 500],
        [new mongoose.Error('Model.findOne() no longer accepts a callback'), 500],
        [new mongoose.Error.ValidationError(), 500],
        [new TypeError('boom'), 500]
    ];
    for (const [error, status] of cases) assert.equal(response(error), status, `${error.name} ${error.code ?? ''}`);
});

test('database failures during a request return JSON 503 or 409 and log the mongo code', async t => {
    const mongo = await MongoMemoryServer.create();
    let server;
    try {
        await withLogs(async logged => {
            await mongoose.connect(mongo.getUri(), { dbName: 'database_errors_test' });
            server = app.listen(0, '127.0.0.1');
            await once(server, 'listening');
            const origin = `http://127.0.0.1:${server.address().port}`;
            const cookie = `manly_session=${'a'.repeat(64)}`;
            const getMe = async requestId => {
                const response = await fetch(`${origin}/api/users/me`, { headers: { Cookie: cookie, 'X-Request-Id': requestId } });
                return { status: response.status, headers: response.headers, body: await response.json() };
            };

            await t.test('a failed session lookup is a 503, not an unhandled error', async () => {
                const findOne = mock.method(Session, 'findOne', () => Promise.reject(unauthorized()));
                try {
                    const requestId = randomUUID();
                    const response = await getMe(requestId);
                    assert.equal(response.status, 503);
                    assert.deepEqual(response.body, { success: false, message: 'Database temporarily unavailable', errors: [] });
                    assert.equal(response.headers.get('x-request-id'), requestId);
                    assert.equal(response.headers.get('cache-control'), 'no-store');
                    const failure = logged.find(record => record.event === 'db.request_failed' && record.requestId === requestId);
                    assert.equal(failure.level, 'error');
                    assert.equal(failure.status, 503);
                    assert.equal(failure.mongoCode, 13);
                    assert.equal(failure.mongoCodeName, 'Unauthorized');
                    assert.match(failure.mongoMessage, /not allowed to do action \[find\]/);
                    assert.ok(!logged.some(record => record.event === 'http.unhandled_error'));
                } finally {
                    findOne.mock.restore();
                }
            });

            await t.test('a duplicate key is a 409 and never logs the key value', async () => {
                const findOne = mock.method(Session, 'findOne', () => Promise.reject(duplicateKey()));
                try {
                    const requestId = randomUUID();
                    const response = await getMe(requestId);
                    assert.equal(response.status, 409);
                    assert.deepEqual(response.body, { success: false, message: 'The request conflicts with existing data', errors: [] });
                    assert.equal(response.headers.get('x-request-id'), requestId);
                    assert.equal(response.headers.get('cache-control'), 'no-store');
                    const failure = logged.find(record => record.event === 'db.request_failed' && record.requestId === requestId);
                    assert.equal(failure.mongoCode, 11000);
                    assert.ok(!JSON.stringify(logged).includes('rider@example.test'));
                } finally {
                    findOne.mock.restore();
                }
            });

            await t.test('a query bug is a 500 with its mongo code logged, not a 503', async () => {
                const findOne = mock.method(Session, 'findOne', () => Promise.reject(
                    new MongoServerError({ code: 2, codeName: 'BadValue', errmsg: 'unknown operator: $foo' })));
                try {
                    const requestId = randomUUID();
                    const response = await getMe(requestId);
                    assert.equal(response.status, 500);
                    assert.deepEqual(response.body, { success: false, message: 'Internal server error', errors: [] });
                    assert.equal(response.headers.get('x-request-id'), requestId);
                    const failure = logged.find(record => record.event === 'http.unhandled_error' && record.requestId === requestId);
                    assert.deepEqual([failure.level, failure.kind, failure.mongoCode, failure.mongoCodeName],
                        ['error', 'MongoServerError', 2, 'BadValue']);
                    assert.ok(!logged.some(record => record.event === 'db.request_failed' && record.requestId === requestId));
                } finally {
                    findOne.mock.restore();
                }
            });

            await t.test('a guest without a session is still 401', async () => {
                const response = await fetch(`${origin}/api/users/me`);
                assert.equal(response.status, 401);
            });
        });
    } finally {
        server?.close();
        await mongoose.disconnect();
        await mongo.stop();
    }
});

test('the expiry sweep warns once per cause with the reason, then once on recovery', async () => {
    await withLogs(async logged => {
        const health = sweepHealthReporter();
        const warnings = () => logged.filter(record => record.event === 'payment.expiry_sweep_unavailable');
        health.failed(unauthorized());
        health.failed(unauthorized());
        assert.equal(warnings().length, 1);
        assert.equal(warnings()[0].level, 'warn');
        assert.equal(warnings()[0].reason, 'database_error');
        assert.equal(warnings()[0].mongoCode, 13);

        health.failed(Object.assign(new Error('unavailable'), { reason: 'database_not_connected' }));
        assert.equal(warnings().length, 2);
        assert.equal(warnings()[1].reason, 'database_not_connected');

        const recovered = () => logged.filter(record => record.event === 'payment.expiry_sweep_recovered');
        health.succeeded({ attempted: 0, failed: 0 });
        assert.equal(recovered().length, 0, 'an idle sweep proves nothing about recovery');
        health.succeeded({ attempted: 2, failed: 2 });
        assert.equal(recovered().length, 0, 'a sweep whose every order failed has not recovered');
        health.succeeded({ attempted: 2, failed: 0 });
        health.succeeded({ attempted: 1, failed: 0 });
        assert.equal(recovered().length, 1);
        health.failed(new TypeError('boom'));
        assert.deepEqual(
            [warnings()[2].reason, warnings()[2].kind], ['unexpected_error', 'TypeError']);
    });
});

test('a persistent sweep failure is warned again every 15 minutes with a count', async () => {
    await withLogs(async logged => {
        let now = 0;
        const health = sweepHealthReporter({ now: () => now });
        const warnings = () => logged.filter(record => record.event === 'payment.expiry_sweep_unavailable');
        for (let minute = 0; minute < 15; minute++, now += 60_000) health.failed(unauthorized());
        assert.equal(warnings().length, 1);
        assert.equal(warnings()[0].consecutiveFailures, 1);
        health.failed(unauthorized());
        assert.equal(warnings().length, 2);
        assert.deepEqual([warnings()[1].repeated, warnings()[1].consecutiveFailures], [true, 16]);
        health.succeeded({ attempted: 1, failed: 0 });
        health.failed(unauthorized());
        assert.equal(warnings()[2].consecutiveFailures, 1, 'the count restarts after recovery');
    });
});

test('an index conflict during the sweep is reported with its code once', async () => {
    const mongo = await MongoMemoryServer.create();
    try {
        await withLogs(async logged => {
            await mongoose.connect(mongo.getUri(), { dbName: 'database_errors_sweep_test' });
            const exists = mock.method(Order, 'exists', () => Promise.resolve({ _id: new mongoose.Types.ObjectId() }));
            const createIndexes = mock.method(Order, 'createIndexes', () => Promise.reject(indexConflict()));
            try {
                for (let run = 0; run < 3; run++) {
                    const stop = startCheckoutExpiration();
                    await stop();
                }
                const sweep = logged.filter(record => record.event === 'payment.expiry_sweep_unavailable');
                const index = logged.filter(record => record.event === 'payment.index_setup_failed');
                assert.equal(createIndexes.mock.callCount(), 3);
                assert.equal(index.length, 1);
                assert.equal(index[0].mongoCode, 85);
                assert.equal(index[0].mongoCodeName, 'IndexOptionsConflict');
                assert.equal(sweep.length, 3, 'each new worker reports its first failure');
                assert.equal(sweep[0].reason, 'index_setup_failed');
                assert.equal(sweep[0].mongoCode, 85);
            } finally {
                exists.mock.restore();
                createIndexes.mock.restore();
            }
        });
    } finally {
        await mongoose.disconnect();
        await mongo.stop();
    }
});
