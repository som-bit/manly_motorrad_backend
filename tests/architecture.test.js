import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Static checks the layer rules in .dependency-cruiser.cjs cannot express.
const root = new URL('..', import.meta.url).pathname;
const walk = dir => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.js') ? [path] : [];
});
const sources = walk(join(root, 'src')).map(path => ({ file: relative(root, path), text: readFileSync(path, 'utf8') }));
const offenders = (pattern, skip) => sources
    .filter(({ file }) => !skip(file))
    .flatMap(({ file, text }) => text.split('\n').flatMap((line, index) => pattern.test(line) ? [`${file}:${index + 1}`] : []));

const envRead = /\bprocess\.env\b/;
test('only src/config.js reads process.env', () => {
    assert.equal(envRead.test('const port = process.env.PORT;'), true);
    assert.deepEqual(offenders(envRead, file => file === 'src/config.js'), []);
});

// A $set of a lifecycle field: status, fulfillment.status or a payment
// stage's state. Initial values on create and query filters are not writes.
const statusWrite = /\$set:\s*\{(?:\$\{[^}]*\}|[^}])*?(?:\bstatus|'fulfillment\.status'|\.state['`]|'state'\))\s*\]?\s*:/;
test('lifecycle status changes happen only in *.state.js', () => {
    for (const line of ["{ $set: { status: 'paid' } }", "$set: { note, 'fulfillment.status': to }", '$set: { [`payments.${stage}.state`]: to }',
        "$set: { [field(stage, 'state')]: 'paid' }"]) {
        assert.equal(statusWrite.test(line), true, line);
    }
    assert.equal(statusWrite.test("Order.find({ status: 'paid' })"), false);
    assert.deepEqual(offenders(statusWrite, file => file.endsWith('.state.js')), []);
});
