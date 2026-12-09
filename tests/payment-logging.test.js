import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { paymentOperation } from '../src/services/payments/payment-operation.js';
import { providerCall } from '../src/services/payments/razorpay-checkout.js';
import { applyRazorpayEvent } from '../src/services/payments/razorpay-webhook.service.js';

// Payment failures are logged at warn with the error's type (never its
// message, which can carry provider details), so production keeps them.
let server, savedFormat;
before(async () => {
    savedFormat = process.env.MANLY_LOG_FORMAT;
    process.env.MANLY_LOG_FORMAT = 'json';
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await server.stop();
    if (savedFormat === undefined) delete process.env.MANLY_LOG_FORMAT;
    else process.env.MANLY_LOG_FORMAT = savedFormat;
});

async function capture(work) {
    const lines = [];
    const { log: consoleLog, error: consoleError } = console;
    console.log = line => lines.push(['log', line]);
    console.error = line => lines.push(['error', line]);
    try {
        await work();
    } finally {
        console.log = consoleLog;
        console.error = consoleError;
    }
    return lines.map(([stream, line]) => ({ stream, ...JSON.parse(line) }));
}

const failing = name => Object.assign(new Error('secret provider detail pay_123'), { name });
const record = (lines, event) => lines.find(line => line.event === event);

test('a payment operation failure is a warn record with the error type', async () => {
    const lines = await capture(() => assert.rejects(paymentOperation(() => { throw failing('TypeError'); }), { statusCode: 503 }));
    const entry = record(lines, 'payment.operation_unavailable');
    assert.equal(entry.level, 'warn');
    assert.equal(entry.stream, 'error');
    assert.equal(entry.kind, 'TypeError');
    assert.doesNotMatch(JSON.stringify(lines), /secret provider detail|pay_123/);
});

test('a provider call failure is a warn record with the error type', async () => {
    const lines = await capture(() => assert.rejects(providerCall(() => Promise.reject(failing('BadRequestError'))), { statusCode: 503 }));
    const entry = record(lines, 'payment.provider_unavailable');
    assert.equal(entry.level, 'warn');
    assert.equal(entry.kind, 'BadRequestError');
});

test('a webhook that cannot be applied is a warn record with the error type', async () => {
    const saved = process.env.RAZORPAY_KEY_ID;
    process.env.RAZORPAY_KEY_ID = 'not-a-test-key';
    try {
        const lines = await capture(() => assert.rejects(applyRazorpayEvent('key-1', 'payment.captured', 'order_1', 'pay_1'), { statusCode: 503 }));
        const entry = lines.find(line => line.event === 'webhook.razorpay_rejected' && line.reason === 'verification_or_application_failed');
        assert.equal(entry.level, 'warn');
        assert.equal(typeof entry.kind, 'string');
    } finally {
        if (saved === undefined) delete process.env.RAZORPAY_KEY_ID;
        else process.env.RAZORPAY_KEY_ID = saved;
    }
});
