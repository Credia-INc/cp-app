'use strict';
// Run: node --test tests/twoway-handoff.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const meet = fs.readFileSync(path.join(__dirname, '..', 'cp-meet.js'), 'utf8');
function section(source, from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a >= 0 && b > a, 'cannot locate section ' + from);
  return source.slice(a, b);
}

test('audio handoff callback only occurs when queued speech resolves', async () => {
  const code = section(meet, '      const patched = function (text, langCode, _creds, onDone) {', '      patched.__cpm = true;');
  let settle;
  const pending = new Promise(resolve => { settle = resolve; });
  const ctx = {
    speakText() { return pending; },
    shortCode: x => x,
    Promise,
    console,
    completed: false
  };
  vm.runInNewContext(code + '\nthis.invoke = patched;', ctx);
  ctx.invoke('Hello', 'en', null, () => { ctx.completed = true; });
  await Promise.resolve();
  assert.equal(ctx.completed, false);
  settle();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(ctx.completed, true);
});

test('automatic turn switching stops on cancelled session', () => {
  const code = section(html, 'function switchToSpeaker(who, sessionId){', 'function updateCallUI(){');
  const ctx = {
    twoWayAutoRunning: true, twoWaySessionId: 7, activeSpeaker: 'A',
    remoteMode: false, started: [],
    document: {
      getElementById(id) {
        if(id === 'call') return { classList: { contains: () => true } };
        return { classList: { remove() {} }, textContent: '' };
      }
    },
    startListeningB() { this.started.push('B'); },
    startListening() { this.started.push('A'); },
    updateTurnLabel() {},
    animateWave() {}
  };
  // Avoid reliance on function receiver when running inside a VM.
  ctx.startListeningB = () => ctx.started.push('B');
  ctx.startListening = () => ctx.started.push('A');
  vm.runInNewContext(code + '\nthis.handoff = switchToSpeaker;',ctx);
  ctx.handoff('B',7);
  assert.deepEqual(ctx.started,['B']);
  ctx.twoWayAutoRunning=false;
  ctx.handoff('A',7);
  assert.deepEqual(ctx.started,['B']);
  ctx.twoWayAutoRunning=true;
  ctx.twoWaySessionId=8;
  ctx.handoff('A',7);
  assert.deepEqual(ctx.started,['B']);
});

test('both speakers hand off only after translated speech', () => {
  assert.match(html,/speakCallTTS\(translated \|\| '', targetLang, tk, \(\) => switchToSpeaker\('B', sessionId\)\)/);
  assert.match(html,/speakCallTTS\(translated \|\| '', targetLang, tk, \(\) => switchToSpeaker\('A', sessionId\)\)/);
  assert.match(html,/!twoWayAutoRunning \|\| sessionId !== twoWaySessionId \|\| !isListeningB/);
  assert.match(html,/!twoWayAutoRunning \|\| sessionId !== twoWaySessionId \|\| !isListening/);
});

test('explicit call termination and language changes invalidate late handoffs', () => {
  for(const name of ['endCall','openLangPicker','swapLangs','selectLang']) {
    const match = html.match(new RegExp('function '+name+'\\([^)]*\\)\\{[\\s\\S]{0,200}twoWayAutoRunning = false;[\\s\\S]{0,100}\\+\\+twoWaySessionId;'));
    assert.ok(match, name+' must cancel the current session');
  }
  assert.match(meet,/return ttsQueue; \/\/ Resolve only when single iOS-safe playback has finished/);
});
