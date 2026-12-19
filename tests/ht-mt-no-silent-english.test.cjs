const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function call(body, env, fetchImpl) {
  const saved = {};
  for (const k of ['AZURE_TRANSLATOR_KEY','AZURE_TRANSLATOR_REGION','HT_MT_URL','HT_KEY']) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, env);
  const realFetch = global.fetch; global.fetch = fetchImpl;
  try {
    const { default: handler } = await import(pathToFileURL(path.join(__dirname, '..', 'api', 'ht-mt.js')).href + '?t=' + Math.random());
    let status = 200, json = null;
    const res = { setHeader(){}, status(s){ status = s; return res; }, json(j){ json = j; return res; }, end(){ return res; } };
    await handler({ method: 'POST', body }, res);
    return { status, json };
  } finally {
    global.fetch = realFetch;
    for (const k in saved) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}
const azureDown = async (url) => url.includes('microsofttranslator') ? { ok: false, status: 500, text: async () => 'down', json: async () => ({}) } : { ok: true, status: 200, json: async () => [{ translation_text: 'Hello' }] };
const env = { AZURE_TRANSLATOR_KEY: 'k', AZURE_TRANSLATOR_REGION: 'r', HT_MT_URL: 'https://hf.example', HT_KEY: 'h' };

test('fallback never returns English for a non-English target', async () => {
  const r = await call({ inputs: 'Bonjour', to: 'es', from: 'fr' }, env, azureDown);
  assert.strictEqual(r.status, 503);
  assert.strictEqual(r.json.error, 'translation_unavailable');
});
test('fallback is allowed for ht -> en', async () => {
  const r = await call({ inputs: 'Mwen renmen ou', to: 'en' }, env, azureDown);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.translation_text, 'Hello');
});
test('text/target aliases are accepted', async () => {
  const azureOk = async () => ({ ok: true, status: 200, json: async () => [{ translations: [{ text: 'Hola', to: 'es' }] }] });
  const r = await call({ text: 'Bonjour', target: 'es', from: 'fr' }, env, azureOk);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.translation_text, 'Hola');
});

test('English fallback rejects a copied Creole sentence', async () => {
  const inputs = 'Mwen renmen ou';
  const r = await call({ inputs, to: 'en' }, { HT_MT_URL: env.HT_MT_URL, HT_KEY: env.HT_KEY },
    async () => ({ ok: true, json: async () => [{ translation_text: inputs }] }));
  assert.equal(r.status, 502);
  assert.equal(r.json.error, 'translation_source_echo');
});
