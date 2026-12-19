'use strict';
// Run: node --test tests/twoway-personal-voice.test.cjs
// Regression: in Two-Way the speaker's cloned voice id (Personal Voice, opt-in) must reach
// speakText. cp-meet.js replaces speakCallTTS at runtime, so the wrapper itself must pass it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const meet = fs.readFileSync(path.join(__dirname, '..', 'cp-meet.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function section(source, from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a >= 0 && b > a, 'cannot locate section ' + from);
  return source.slice(a, b);
}

function runWrapper(windowObj) {
  const code = section(meet, '      const patched = function (text, langCode, _creds, onDone) {', '      patched.__cpm = true;');
  const calls = [];
  const ctx = { speakText(...a) { calls.push(a); return Promise.resolve(); }, shortCode: x => x, Promise, console, window: windowObj };
  vm.runInNewContext(code + '\nthis.invoke = patched;', ctx);
  return { calls, invoke: ctx.invoke };
}

test('wrapper passes the voice id from window.twoWayVoiceId to speakText', async () => {
  const r = runWrapper({ twoWayVoiceId: () => 'VOICE123456' });
  r.invoke('Bonjour', 'fr', null, () => {});
  assert.deepEqual(r.calls[0].slice(0,3), ['Bonjour', 'fr', 'VOICE123456']);
  assert.equal(typeof r.calls[0][4], 'function');
  assert.equal(r.calls[0][4](), true);
});

test('wrapper passes null when Personal Voice is off or the hook is missing', () => {
  const off = runWrapper({ twoWayVoiceId: () => null });
  off.invoke('Hello', 'en', null, () => {});
  assert.equal(off.calls[0][2], null);
  const none = runWrapper({});
  none.invoke('Hello', 'en', null, () => {});
  assert.equal(none.calls[0][2], null);
});

test('index.html twoWayVoiceId only returns a voice when Personal Voice is ON', () => {
  const fn = section(html, 'window.twoWayVoiceId = function(){', '// Share MY cloned voice');
  const mk = (on) => { const ctx = { keepOriginalVoice: on, activeSpeaker: 'A', speakerVoiceId: s => 'ID_' + s, window: {} }; vm.runInNewContext(fn, ctx); return ctx.window.twoWayVoiceId; };
  assert.equal(mk(true)(), 'ID_A');
  assert.equal(mk(false)(), null);
});
