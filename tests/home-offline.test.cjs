const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = read('index.html');

test('speech status follows SDK availability and connectivity without promising readiness', () => {
  const label = {};
  const listeners = {};
  const window = { addEventListener: (name, fn) => { listeners[name] = fn; } };
  const navigator = { onLine: true };
  const document = { getElementById: id => id === 'speechStatus' && label };
  vm.runInNewContext(html.slice(html.indexOf('function updateSpeechStatus'), html.indexOf('const CP_TOKEN_URL')), { window, navigator, document });
  assert.doesNotMatch(html, /AI Engine Ready/);
  assert.match(label.textContent, /unavailable/);
  navigator.onLine = false;
  listeners.offline();
  assert.match(label.textContent, /Offline/);
  window.SpeechSDK = { TranslationRecognizer() {} };
  navigator.onLine = true;
  listeners.online();
  assert.match(label.textContent, /SDK loaded/);
});

test('conference transcript starts empty', () => {
  assert.match(html, /<div id="confTranscript">\s*<\/div>/);
});

function worker(fetch) {
  const handlers = {};
  const origin = 'https://example.org';
  const self = { location: { origin }, addEventListener: (name, fn) => { handlers[name] = fn; } };
  const entries = new Map([['/index.html', 'HTML'], [origin + '/app.js', 'JS']]);
  const caches = { open: async () => ({
    match: async req => entries.get(req.url || req),
    put: async (req, resp) => entries.set(req.url, await resp.text())
  }) };
  vm.runInNewContext(read('sw.js'), { self, caches, fetch, URL, Response });
  return async (path, mode = 'cors') => {
    let result, pending;
    handlers.fetch({
      request: { url: new URL(path, origin).href, method: 'GET', mode },
      respondWith(p) { result = p; },
      waitUntil(p) { pending = p; }
    });
    await pending;
    return result;
  };
}

test('offline fallback is limited to navigations and respects cached scripts', async () => {
  const request = worker(async () => { throw Error('offline'); });
  assert.equal(await request('/call', 'navigate'), 'HTML');
  assert.equal(await request('/app.js'), 'JS');
  assert.equal((await request('/missing.js')).type, 'error');
  assert.equal(await request('https://aka.ms/sdk'), undefined);
  assert.equal(await request('/api/token'), undefined);
});

test('network wins and failed updates preserve the last good script', async () => {
  let status = 200;
  const request = worker(async () => {
    if (!status) throw Error('offline');
    return new Response(status === 200 ? 'updated' : 'error', { status });
  });
  assert.equal(await (await request('/app.js')).text(), 'updated');
  status = 503;
  assert.equal((await request('/app.js')).status, 503);
  status = 0;
  assert.equal(await request('/app.js'), 'updated');
});
