'use strict';
// Run: node --test tests/creole-tts.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

async function request(file, { env = {}, text = 'Bonjou, kijan ou ye?', status = 200 } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  let called = 0;
  let external = null;
  const ctx = {
    process: { env },
    AbortController, setTimeout, clearTimeout, Buffer,
    fetch: async (url, options) => {
      called++;
      external = { url, options };
      return {
        ok: status >= 200 && status < 300, status,
        headers: { get: () => status === 200 ? 'audio/mpeg' : 'application/json' },
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      };
    }
  };
  vm.runInNewContext(source.replace('export default async function handler', 'async function handler') + '\nthis.handler=handler;', ctx, { filename: file });
  const headers = {};
  const output = { status: 200, body: null };
  const res = {
    setHeader(k, v) { headers[k.toLowerCase()] = v; return this; },
    status(v) { output.status = v; return this; },
    json(value) { output.body = value; return this; },
    send(value) { output.body = value; return this; },
    end() { return this; }
  };
  const req = { method: 'GET', headers: { origin: 'https://loquivox.app' }, query: { text } };
  await ctx.handler(req, res);
  return { called, external, headers, output };
}

for (const file of ['api/ht-tts.js', 'ht-tts.js']) {
  test(file + ': unavailable by default, no Azure or paid provider call', async () => {
    const r = await request(file);
    assert.equal(r.output.status, 503);
    assert.equal(r.called, 0);
    assert.match(r.output.body.error, /not configured/);
  });

  test(file + ': valid explicit opt-in routes only to a configured voice', async () => {
    const r = await request(file, { env: {
      HT_TTS_ENABLED: 'true',
      ELEVENLABS_API_KEY: 'test-key-only',
      ELEVENLABS_HT_VOICE_ID: 'TESTVOICEIDENTIFIER123',
    } });
    assert.equal(r.output.status, 200);
    assert.equal(r.called, 1);
    assert.match(r.external.url, /^https:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\/TESTVOICEIDENTIFIER123$/);
    assert.equal(r.external.options.method, 'POST');
    assert.equal(r.external.options.headers['xi-api-key'], 'test-key-only');
    assert.ok(!r.external.url.includes('azure'));
    assert.equal(r.headers['content-type'], 'audio/mpeg');
  });

  test(file + ': rejects oversized input without service call', async () => {
    const r = await request(file, { env: {
      HT_TTS_ENABLED: 'true', ELEVENLABS_API_KEY: 'demo', ELEVENLABS_HT_VOICE_ID: 'TESTVOICEIDENTIFIER123'
    }, text: 'a'.repeat(1201) });
    assert.equal(r.output.status, 400);
    assert.equal(r.called, 0);
  });

  test(file + ': provider failure does not fall back to French voice', async () => {
    const r = await request(file, { env: {
      HT_TTS_ENABLED: 'true', ELEVENLABS_API_KEY: 'demo', ELEVENLABS_HT_VOICE_ID: 'TESTVOICEIDENTIFIER123'
    }, status: 500 });
    assert.equal(r.output.status, 502);
    assert.equal(r.called, 1);
    assert.doesNotMatch(JSON.stringify(r.output.body), /fr-CA|French|Azure/);
  });
}

test('both live audio engines avoid French substitution and use POST body for Creole', () => {
  const remote = fs.readFileSync(path.join(__dirname, '..', 'cp-remote.js'), 'utf8');
  const meet = fs.readFileSync(path.join(__dirname, '..', 'cp-meet.js'), 'utf8');
  assert.doesNotMatch(remote, /ht:\s*'fr-CA-JeanNeural'/);
  const start = remote.indexOf('function speakTranslation(m)');
  const end = remote.indexOf('function setLanguage(', start);
  assert.ok(start >= 0 && end > start);
  const speak = remote.slice(start, end);
  assert.match(speak, /const lang = state\.myLang;/);
  assert.match(speak, /m\.translations\?\.\[lang\]/);
  assert.match(speak, /if \(m\.voiceId && lang !== 'ht'\)/);
  assert.match(speak, /if \(lang === 'ht'\) \{[\s\S]*?fetch\(HT_TTS_URL,[\s\S]*?if \(!r\.ok\)[\s\S]*?return;[\s\S]*?await playRemoteSource\(src\);\s*resolve\(\);\s*return;/);
  assert.match(speak, /TTS_VOICES\[lang\]/);
  assert.match(remote, /fetch\(HT_TTS_URL, \{\s*method: 'POST'/);
  assert.match(meet, /fetch\(HT_TTS, \{\s*method: 'POST'/);
  assert.doesNotMatch(meet, /\?text=/);
});

test('remote recognition never requests unsupported Azure Creole target', () => {
  const remote = fs.readFileSync(path.join(__dirname, '..', 'cp-remote.js'), 'utf8');
  assert.match(remote, /state\.myLang === 'ht' \|\| state\.mySpeechLang === 'fr-HT'/);
  assert.match(remote, /AZURE_TARGETS\.has\(code\) && code !== state\.myLang/);
  assert.match(remote, /const AZURE_TARGETS = new Set\(/);
  assert.doesNotMatch(remote, /'ht'\s*,\s*'fr'/);
  assert.doesNotMatch(remote, /\['en', 'fr', 'es', 'pt', 'ht', 'de'\]/);
});

test('remote voice selection covers all non-Creole destinations, including Mandarin', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const targets = vm.runInNewContext(read('index.html').match(/const LANG_TRANS = [\s\S]*?};/)[0] + 'Object.values(LANG_TRANS)');
  for (const file of ['cp-meet.js', 'cp-remote.js']) {
    const source = read(file);
    const voices = vm.runInNewContext(source.match(/const TTS_VOICES = [\s\S]*?};/)[0] + 'TTS_VOICES');
    assert.equal(voices['zh-Hans'], 'zh-CN-YunxiNeural');
    assert.equal(voices.zh, voices['zh-Hans']);
    for (const code of targets.filter(c => c !== 'ht')) {
      assert.equal(voices[code].split('-')[0], code.split('-')[0]);
    }
    assert.doesNotMatch(source, /TTS_VOICES\[lang\]\s*\|\|\s*'en-US/);
  }
});

test('Remote playback helper preserves start and cloned voice fallback', async () => {
  const remote = fs.readFileSync(path.join(__dirname, '..', 'cp-remote.js'), 'utf8');
  const helper = remote.slice(remote.indexOf('function playRemoteSource('), remote.indexOf('function speakTranslation('));
  const timers = [];
  const ctx = {setTimeout: fn => (timers.push(fn), timers.length), clearTimeout: () => {}, console: {warn() {}}};
  vm.runInNewContext(helper + '\nthis.play = playRemoteSource;', ctx);
  for (const mode of ['ended', 'timeout', 'throw']) {
    let stopped = 0, disconnected = 0;
    const source = {buffer:{duration:1}, start(){if(mode==='throw') throw Error('start');}, stop(){stopped++;}, disconnect(){disconnected++;}};
    const pending = ctx.play(source);
    if(mode==='ended') source.onended();
    if(mode==='timeout') timers.at(-1)();
    assert.equal(await pending, mode !== 'throw');
    assert.equal(disconnected, 1);
    assert.equal(stopped, mode === 'ended' ? 0 : 1);
  }
  assert.match(remote, /if \(await playRemoteSource\(psrc\)\) \{\s*resolve\(\);\s*return;/);
});
