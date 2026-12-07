// Merges every fragment in scripts/openapi/fragments into docs/openapi.json.
// Fragments own their paths and schemas outright: rerunning replaces them.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const specUrl = new URL('../../docs/openapi.json', import.meta.url);
const fragmentsUrl = new URL('./fragments/', import.meta.url);
const spec = JSON.parse(readFileSync(specUrl, 'utf8'));

for (const file of readdirSync(fragmentsUrl).filter(name => name.endsWith('.js')).sort()) {
    const { paths = {}, schemas = {}, replace = [], patch } = (await import(new URL(file, fragmentsUrl))).default;
    for (const path of replace) delete spec.paths[path];
    for (const [path, item] of Object.entries(paths)) spec.paths[path] = { ...spec.paths[path], ...item };
    Object.assign(spec.components.schemas, schemas);
    // patch(spec) edits existing entries in place; it must be idempotent.
    patch?.(spec);
}
writeFileSync(specUrl, JSON.stringify(spec, null, 2) + '\n');
