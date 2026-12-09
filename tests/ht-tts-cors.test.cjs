'use strict';
// Run: node --test tests/ht-tts-cors.test.cjs
// Regression: loquivox.app redirects to www.loquivox.app; the Creole TTS endpoint is called
// cross-origin (cp-app-rho.vercel.app), so BOTH origins must be allowed or Creole is silent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

async function cors(origin, method) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'api', 'ht-tts.js'), 'utf8');
  const ctx = { process: { env: {} }, AbortController, setTimeout, clearTimeout, Buffer, fetch: async () => { throw new Error('no network'); } };
  vm.runInNewContext(source.replace('export default async function handler', 'async function handler') + '\nthis.handler=handler;', ctx);
  const headers = {};
  const res = { setHeader(k, v) { headers[k.toLowerCase()] = v; return this; }, status() { return this; }, json() { return this; }, send() { return this; }, end() { return this; } };
  await ctx.handler({ method, headers: { origin }, query: { text: 'Bonjou' }, body: { text: 'Bonjou' } }, res);
  return headers;
}

for (const origin of ['https://loquivox.app', 'https://www.loquivox.app']) {
  test('ht-tts allows ' + origin + ' (preflight and POST)', async () => {
    assert.equal((await cors(origin, 'OPTIONS'))['access-control-allow-origin'], origin);
    assert.equal((await cors(origin, 'POST'))['access-control-allow-origin'], origin);
  });
}

test('ht-tts does not allow an unknown origin', async () => {
  const h = await cors('https://evil.example', 'POST');
  assert.equal(h['access-control-allow-origin'], undefined);
  const h2 = await cors('https://www.loquivox.app.evil.example', 'POST');
  assert.equal(h2['access-control-allow-origin'], undefined);
});
