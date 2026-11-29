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

test('attendee rendering never mislabels the original speech as a translation', () => {
  const from = html.indexOf('function conferenceAttendeeText(');
  const end = html.indexOf('// Wire up CPRemote events for conference attendees', from);
  assert.ok(from >= 0 && end > from);
  const ctx = {};
  vm.runInNewContext(html.slice(from,end) + '\nthis.choose=conferenceAttendeeText;',ctx);
  const noTranslation = ctx.choose({srcLang:'en',original:'I agree',translations:{}}, 'ht');
  assert.equal(noTranslation.translated,false);
  assert.match(noTranslation.text,/unavailable/i);
  const withTranslation = ctx.choose({srcLang:'en',original:'I agree',translations:{fr:"Je suis d'accord"}}, 'fr');
  assert.equal(withTranslation.translated,true);
  assert.equal(withTranslation.text,"Je suis d'accord");
  const native = ctx.choose({srcLang:'en',original:'I agree',translations:{}}, 'en');
  assert.equal(native.translated,true);
  assert.equal(native.text,'I agree');
});

test('partial captions use textContent and do not invent translated speech', () => {
  assert.match(html, /showConfInterim\(e\.result\.text, e\.result\.translations, targets\)/);
  assert.match(html, /partials\[code\] = value/);
  assert.match(html,/document\.getElementById\('attPartialText'\)\.textContent = view\.translated \? view\.text : ''/);
  assert.doesNotMatch(html,/document\.getElementById\('attPartialText'\)\.innerHTML = txt/);
  assert.match(html,/if\(view\.translated && view\.text\) speakConf\(view\.text, confJoinLang\.code\)/);
});

test('conference latency diagnostics retain only numeric timings', () => {
  assert.match(html, /CONF_SEGMENTATION_SILENCE_MS = 650/);
  assert.match(html, /Speech_SegmentationSilenceTimeoutMs/);
  assert.match(html, /SpeechServiceResponse_RecognitionLatencyMs/);
  assert.match(html, /window\.LQConferenceDiagnostics = \(\) =>/);
  const from = html.indexOf('window.LQConferenceDiagnostics = ');
  const to = html.indexOf('function confTargetSet(', from);
  assert.ok(from > 0 && to > from);
  const snippet = html.slice(from, to);
  assert.doesNotMatch(snippet, /transcript|speakerName|rawAudio|utteranceText/i);
  assert.match(html, /if\(confRecognizer !== activeConfRecognizer\) return/);
});

test('remote calls do not display untranslated language or inject HTML', () => {
  assert.match(html,/document\.getElementById\('origA'\)\.textContent = data\.text \|\| ''/);
  assert.match(html,/data\.translations\?\.\[myLang\]/);
  assert.match(html,/Translation unavailable for ' \+ currentLangA\.name/);
  assert.match(html,/document\.getElementById\('origB'\)\.textContent = txt/);
  assert.doesNotMatch(html,/document\.getElementById\('origB'\)\.innerHTML = txt/);
});
