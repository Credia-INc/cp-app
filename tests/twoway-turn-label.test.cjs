'use strict';
// Run: node --test tests/twoway-turn-label.test.cjs
// Regression: after a language change the Two-Way turn label must show the NEW language
// (Repro 21e1439: A = Haitian Creole, label still read "Speaker A · English").
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function section(from, to) {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a >= 0 && b > a, 'cannot locate section ' + from);
  return html.slice(a, b);
}

function makeCtx() {
  const els = {};
  const el = id => els[id] || (els[id] = { textContent: '', classList: { add() {}, remove() {}, contains: () => false } });
  return {
    els,
    remoteMode: false, twoWayAutoRunning: false, activeSpeaker: 'A',
    currentLangA: { flag: '🇭🇹', name: 'Haitian Creole' },
    currentLangB: { flag: '🇫🇷', name: 'French' },
    document: { getElementById: el }
  };
}

test('updateCallUI refreshes the turn label with the new language', () => {
  const code = section('function updateTurnLabel(){', 'function switchToSpeaker(who, sessionId){') +
               section('function updateCallUI(){', 'function swapLangs(){');
  const ctx = makeCtx();
  vm.runInNewContext(code + '\nthis.run = updateCallUI;', ctx);
  ctx.run();
  assert.match(ctx.els.turnLabel.textContent, /Speaker A · 🇭🇹 Haitian Creole/);
  assert.doesNotMatch(ctx.els.turnLabel.textContent, /English/);
  ctx.currentLangB = { flag: '🇺🇸', name: 'English' };
  ctx.activeSpeaker = 'B';
  ctx.run();
  assert.match(ctx.els.turnLabel.textContent, /Speaker B · 🇺🇸 English/);
});

test('updateCallUI calls updateTurnLabel', () => {
  const fn = section('function updateCallUI(){', 'function swapLangs(){');
  assert.match(fn, /updateTurnLabel\(\)/);
});
