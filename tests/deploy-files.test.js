import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('render.yaml lists every config variable with sync: false and no values', () => {
    const yaml = read('render.yaml');
    const declared = [...yaml.matchAll(/- key: (\w+)\n\s+sync: false/g)].map(match => match[1]);
    assert.equal([...yaml.matchAll(/- key:/g)].length, declared.length, 'every variable is sync: false');
    assert.equal(/\bvalue:|generateValue/.test(yaml), false, 'no values in the blueprint');
    const schema = read('src/config.js').match(/z\.object\(\{([\s\S]*?)\}\);\nconst keys/)[1];
    const used = [...schema.matchAll(/\b([A-Z][A-Z0-9_]{2,}):/g)].map(match => match[1]);
    assert.deepEqual(used.filter(key => !declared.includes(key)), [], 'a config variable is missing from render.yaml');
    assert.deepEqual(declared.filter(key => !used.includes(key)), [], 'render.yaml names a variable the API does not read');
    for (const line of ['region: singapore', 'buildCommand: npm ci --omit=dev', 'startCommand: npm start', 'healthCheckPath: /healthz']) {
        assert.ok(yaml.includes(line), line);
    }
});

test('the Node version is pinned for Render and satisfies engines', () => {
    assert.equal(read('.node-version').trim(), '22.23.5');
    const minimum = JSON.parse(read('package.json')).engines.node.match(/>=(\d+\.\d+\.\d+)/)[1].split('.').map(Number);
    const pinned = [22, 23, 5];
    assert.ok(pinned[0] > minimum[0] || (pinned[0] === minimum[0] && (pinned[1] > minimum[1] || (pinned[1] === minimum[1] && pinned[2] >= minimum[2]))));
});
