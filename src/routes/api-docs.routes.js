import { readFileSync } from 'node:fs';
import { Router } from 'express';
import swaggerAssets from 'swagger-ui-dist';

const spec = readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8');
const assets = swaggerAssets.getAbsoluteFSPath();
const router = Router({ caseSensitive: true });

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
router.get('/', (req, res) => {
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.send(`<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Manly Motorrad API</title>
<link rel="stylesheet" href="/api/docs/swagger-ui.css">
<div id="swagger-ui"></div>
<script defer src="/api/docs/swagger-ui-bundle.js"></script>
<script defer src="/api/docs/init.js"></script></html>`);
});
router.get('/openapi.json', (req, res) => res.type('application/json').send(spec));
router.get('/swagger-ui.css', (req, res) => res.sendFile('swagger-ui.css', { root: assets }));
router.get('/swagger-ui-bundle.js', (req, res) => res.sendFile('swagger-ui-bundle.js', { root: assets }));
router.get('/init.js', (req, res) => res.type('application/javascript').send(
    "SwaggerUIBundle({url:'/api/docs/openapi.json',dom_id:'#swagger-ui',supportedSubmitMethods:[],validatorUrl:null});"
));

export default router;
