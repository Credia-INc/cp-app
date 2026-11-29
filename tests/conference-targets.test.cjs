'use strict';
// Regression tests for #71: node --test tests/conference-targets.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function setup() {
  const from = html.indexOf('function confTargetSet(');
  const to = html.indexOf('function escapeHtml(', from);
  assert.ok(from > 0 && to > from, 'conference target helper source exists');
  const ctx = {
    LANG_TRANS: {
      English: 'en', French: 'fr', Spanish: 'es', Russian: 'ru',
      Chinese: 'zh-Hans', Arabic: 'ar', 'Haitian Creole': 'ht',
      Portuguese: 'pt', German: 'de', Japanese: 'ja', Italian: 'it',
    },
    CONF_TARGETS: ['English','French','Spanish','Russian','Chinese','Arabic','Haitian Creole'],
    confLang: { name: 'English' }, confCurrentTargets: [],
    Set,
  };
  vm.runInNewContext(html.slice(from, to) + '\nthis.targets=confTargetSet;this.changed=confTargetsChanged;', ctx);
  return ctx;
}

test('never sends Creole to Azure or silently requests French for it', () => {
  const c = setup();
  assert.ok(!Array.from(c.targets(['ht'], 'English')).includes('ht'));
  assert.ok(!Array.from(c.targets(['ht'], 'English')).includes('en'));
});

test('same roster does not restart even with unsupported language', () => {
  const c = setup();
  c.confCurrentTargets = Array.from(c.targets(['ht','fr'], 'English'));
  assert.equal(c.changed(['ht','fr']), false);
});

test('same roster does not restart when more than six valid targets join', () => {
  const c = setup();
  const attendees=['fr','es','ru','zh-Hans','ar','de','ja','it','ht'];
  c.confCurrentTargets = Array.from(c.targets(attendees, 'English'));
  assert.equal(c.confCurrentTargets.length, 6);
  assert.equal(c.changed(attendees), false);
});

test('supported newly requested language changes target set once', () => {
  const c = setup();
  const initial = ['fr','es'];
  c.confCurrentTargets = Array.from(c.targets(initial, 'English'));
  assert.equal(c.changed(['de','fr','es']), true);
  c.confCurrentTargets = Array.from(c.targets(['de','fr','es'], 'English'));
  assert.equal(c.changed(['de','fr','es']), false);
});

test('speaker language and duplicates are excluded', () => {
  const c = setup();
  const targets=Array.from(c.targets(['en','en','fr','fr','es'], 'English'));
  assert.equal(targets.filter(x => x === 'fr').length, 1);
  assert.equal(targets.includes('en'), false);
});

test('restart retains transcript and closes only its former recognizer', () => {
  assert.match(html, /startConference\(\{preserveTranscript:true\}\)/);
  assert.match(html, /if\(!options\.preserveTranscript\) document\.getElementById\('confTranscript'\)\.innerHTML = ''/);
  assert.match(html, /const oldRecognizer = confRecognizer;\s*confRecognizer = null;/);
  assert.match(html, /oldRecognizer\.stopContinuousRecognitionAsync\(\(\) => \{ oldRecognizer\.close\(\); \}\)/);
});

test('roster reordering alone never restarts conference recognizer', () => {
  const c = setup();
  c.confCurrentTargets = Array.from(c.targets(['fr','ar','es','ht'], 'English'));
  assert.equal(c.changed(['es','ht','fr','ar']), false);
});

test('cancellation of a previous recognizer cannot stop the new conference session', () => {
  assert.match(html, /const activeConfRecognizer = confRecognizer;/);
  assert.match(html, /if\(confRecognizer === activeConfRecognizer\) stopConference\('▶ Resume session'\)/);
});
