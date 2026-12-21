import { object, op } from '../helpers.js';

const health = object({
    status: { type: 'string', enum: ['ok', 'degraded'] },
    database: { type: 'string', enum: ['up', 'down'] },
    uptimeSeconds: { type: 'integer' }
});

export default {
    patch(spec) {
        const unavailable = spec.paths['/api/health'].get.responses['503'];
        unavailable.content['application/json'] = { schema: health, example: { status: 'degraded', database: 'down', uptimeSeconds: 120 } };
    },
    paths: {
        '/api/health': {
            get: op({
                tag: 'Catalog', summary: 'API and database health', auth: 'public', errors: [[503, 'The database is not answering']],
                description: 'Public, plain JSON (not the usual envelope), Cache-Control: no-store. 200 when MongoDB answers a ping, 503 when it does not. The answer is cached for 5 seconds. No error text, hosts or versions. /healthz (process only) and /readyz (database ping) sit outside /api for the platform health check.',
                raw: {
                    description: 'Database up', headers: { 'X-Request-Id': { schema: { type: 'string', format: 'uuid' } } },
                    content: { 'application/json': { schema: health } }
                }
            })
        }
    }
};
